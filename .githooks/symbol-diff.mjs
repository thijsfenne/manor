/**
 * TypeScript AST-based symbol analysis for `.githooks/affected-tests.mjs`.
 *
 * Parses value vs. type-only imports/re-exports, diffs top-level runtime exports
 * between HEAD and staged versions of a file, and traces intra-file dependencies
 * (including mutable module-state writes). Falls back conservatively to `'ALL'`
 * whenever syntax errors, top-level side effects, or unanalyzable constructs appear.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export const ALL_SYMBOLS = 'ALL'

const tsCache = new Map()

/**
 * Loads the TypeScript compiler API that `apps/web` keeps, or returns `null` if
 * unavailable so callers can fall back cleanly to whole-file dependency tracing. The
 * native compiler at the workspace root, which does the type checks, has no such API.
 */
export function loadTypeScript(root) {
  const key = path.resolve(root)
  if (tsCache.has(key)) return tsCache.get(key)
  const anchors = [
    path.join(key, 'apps/web/package.json'),
    new URL('../apps/web/package.json', import.meta.url),
  ]
  let loaded = null
  for (const anchor of anchors) {
    try {
      if (typeof anchor === 'string' && !existsSync(anchor)) continue
      const req = createRequire(anchor)
      const found = req('typescript')
      if (typeof found.createSourceFile !== 'function') continue
      loaded = found
      break
    } catch {
      // Try the next anchor.
    }
  }
  tsCache.set(key, loaded)
  return loaded
}

function scriptKindFor(ts, filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.tsx') return ts.ScriptKind.TSX
  if (ext === '.jsx') return ts.ScriptKind.JSX
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function languageVariantFor(ts, filePath) {
  const ext = path.extname(filePath).toLowerCase()
  return ext === '.tsx' || ext === '.jsx' ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard
}

function createSourceFile(ts, filePath, text) {
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, scriptKindFor(ts, filePath))
}

function hasParseErrors(sf) {
  return Array.isArray(sf.parseDiagnostics) && sf.parseDiagnostics.length > 0
}

function hasModifier(ts, node, kind) {
  return Array.isArray(node.modifiers) && node.modifiers.some((mod) => mod.kind === kind)
}

/**
 * Produces a trivia-free canonical token string for a slice of source text so
 * whitespace and comment-only edits compare equal while all code edits differ.
 */
function canonicalTokens(ts, text, start, end, filePath) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, languageVariantFor(ts, filePath), text.slice(start, end))
  const parts = []
  let token = scanner.scan()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    parts.push(`${token}:${scanner.getTokenText()}`)
    token = scanner.scan()
  }
  return parts.join('\0')
}

function collectBindingNames(ts, nameNode, out) {
  if (!nameNode) return
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text)
    return
  }
  if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(ts, el.name, out)
    }
  }
}

const MUTATING_METHODS = new Set([
  'set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
])

function rootIdentifierOf(ts, expr) {
  let cur = expr
  while (cur) {
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
      cur = cur.expression
    } else if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      cur = cur.expression
    } else if (ts.isIdentifier(cur)) {
      return cur.text
    } else {
      return null
    }
  }
  return null
}

function isAssignmentOperator(ts, kind) {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
}

/**
 * Collects runtime identifier reads (`refs`) and mutations (`writes`) within an AST
 * subtree, skipping pure TypeScript type positions and non-computed property names.
 */
function collectValueRefs(ts, rootNode, refs, writes) {
  /** @type {Map<string, Set<string>>} */
  const localAliases = new Map()
  const recordAlias = (name, initRefs) => {
    let set = localAliases.get(name)
    if (!set) {
      set = new Set()
      localAliases.set(name, set)
    }
    for (const r of initRefs) {
      if (r !== name) set.add(r)
    }
  }
  function visit(node) {
    if (!node) return
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node)) {
      return
    }
    if (ts.isHeritageClause(node)) {
      if (node.token === ts.SyntaxKind.ImplementsKeyword) return
      for (const t of node.types) visit(t.expression)
      return
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
      visit(node.expression)
      return
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      // Detect mutations like `Object.assign(target, ...)`, `Reflect.set(target, ...)`, `cache.set(...)`, `items.push(...)`.
      if (ts.isCallExpression(node)) {
        if (
          ts.isPropertyAccessExpression(node.expression)
          && ts.isIdentifier(node.expression.expression)
          && (
            (node.expression.expression.text === 'Object'
              && (node.expression.name.text === 'assign' || node.expression.name.text === 'defineProperty' || node.expression.name.text === 'defineProperties'))
            || (node.expression.expression.text === 'Reflect'
              && (node.expression.name.text === 'set' || node.expression.name.text === 'deleteProperty' || node.expression.name.text === 'defineProperty'))
          )
          && node.arguments.length > 0
        ) {
          const target = rootIdentifierOf(ts, node.arguments[0])
          if (target) writes.add(target)
        } else if (ts.isPropertyAccessExpression(node.expression) && MUTATING_METHODS.has(node.expression.name.text)) {
          const target = rootIdentifierOf(ts, node.expression.expression)
          if (target) writes.add(target)
        }
      }
      visit(node.expression)
      if (node.arguments) {
        for (const arg of node.arguments) visit(arg)
      }
      return
    }
    if (ts.isBinaryExpression(node) && isAssignmentOperator(ts, node.operatorToken.kind)) {
      const target = rootIdentifierOf(ts, node.left)
      if (target) writes.add(target)
      visit(node.left)
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) {
        const rhsRefs = new Set()
        collectValueRefs(ts, node.right, rhsRefs, writes)
        for (const r of rhsRefs) refs.add(r)
        recordAlias(node.left.text, rhsRefs)
      } else {
        visit(node.right)
      }
      return
    }
    if (ts.isDeleteExpression(node)) {
      const target = rootIdentifierOf(ts, node.expression)
      if (target) writes.add(target)
      visit(node.expression)
      return
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      const target = rootIdentifierOf(ts, node.operand)
      if (target) writes.add(target)
      visit(node.operand)
      return
    }
    if (ts.isPropertyAccessExpression(node)) {
      visit(node.expression)
      return
    }
    if (ts.isPropertyAssignment(node)) {
      if (ts.isComputedPropertyName(node.name)) visit(node.name.expression)
      visit(node.initializer)
      return
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      refs.add(node.name.text)
      if (node.objectAssignmentInitializer) visit(node.objectAssignmentInitializer)
      return
    }
    if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
      if (node.name && ts.isComputedPropertyName(node.name)) visit(node.name.expression)
      for (const param of node.parameters) visit(param)
      if (node.body) visit(node.body)
      return
    }
    if (ts.isPropertyDeclaration(node)) {
      if (node.name && ts.isComputedPropertyName(node.name)) visit(node.name.expression)
      if (node.initializer) visit(node.initializer)
      return
    }
    if (ts.isParameter(node)) {
      if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) visit(node.name)
      if (node.initializer) visit(node.initializer)
      return
    }
    if (ts.isVariableDeclaration(node)) {
      if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) visit(node.name)
      if (node.initializer) {
        const bNames = []
        collectBindingNames(ts, node.name, bNames)
        const initRefs = new Set()
        collectValueRefs(ts, node.initializer, initRefs, writes)
        for (const r of initRefs) refs.add(r)
        for (const b of bNames) recordAlias(b, initRefs)
      }
      return
    }
    if (ts.isBindingElement(node)) {
      if (node.propertyName && ts.isComputedPropertyName(node.propertyName)) visit(node.propertyName.expression)
      if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) visit(node.name)
      if (node.initializer) visit(node.initializer)
      return
    }
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
      for (const param of node.parameters) visit(param)
      if (node.body) visit(node.body)
      return
    }
    if (ts.isLabeledStatement(node)) {
      visit(node.statement)
      return
    }
    if (ts.isIdentifier(node)) {
      refs.add(node.text)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(rootNode)

  const writeQueue = [...writes]
  while (writeQueue.length > 0) {
    const cur = writeQueue.pop()
    const targets = localAliases.get(cur)
    if (!targets) continue
    for (const target of targets) {
      if (!writes.has(target)) {
        writes.add(target)
        writeQueue.push(target)
      }
    }
  }
}

function isPureClassLike(ts, node) {
  if (ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0) return false
  if (node.heritageClauses) {
    for (const clause of node.heritageClauses) {
      if (clause.token === ts.SyntaxKind.ImplementsKeyword) continue
      for (const t of clause.types) {
        if (!isPureInitializer(ts, t.expression)) return false
      }
    }
  }
  for (const member of node.members) {
    if (ts.canHaveDecorators(member) && (ts.getDecorators(member)?.length ?? 0) > 0) return false
    if (ts.isClassStaticBlockDeclaration(member)) return false
    if (member.name && ts.isComputedPropertyName(member.name) && !isPureInitializer(ts, member.name.expression)) {
      return false
    }
    if (
      ts.isPropertyDeclaration(member)
      && hasModifier(ts, member, ts.SyntaxKind.StaticKeyword)
      && member.initializer
      && !isPureInitializer(ts, member.initializer)
    ) {
      return false
    }
  }
  return true
}

function isPureInitializer(ts, expr) {
  if (!expr) return true
  if (
    ts.isStringLiteral(expr)
    || ts.isNoSubstitutionTemplateLiteral(expr)
    || ts.isNumericLiteral(expr)
    || ts.isBigIntLiteral(expr)
    || ts.isRegularExpressionLiteral(expr)
    || expr.kind === ts.SyntaxKind.TrueKeyword
    || expr.kind === ts.SyntaxKind.FalseKeyword
    || expr.kind === ts.SyntaxKind.NullKeyword
    || ts.isIdentifier(expr)
    || ts.isArrowFunction(expr)
    || ts.isFunctionExpression(expr)
  ) {
    return true
  }
  if (ts.isClassExpression(expr)) return isPureClassLike(ts, expr)
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isTypeAssertionExpression(expr)) {
    return isPureInitializer(ts, expr.expression)
  }
  if (ts.isPrefixUnaryExpression(expr)) return isPureInitializer(ts, expr.operand)
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.every((el) => isPureInitializer(ts, el))
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.every((prop) => {
      if (ts.isPropertyAssignment(prop)) {
        return (!ts.isComputedPropertyName(prop.name) || isPureInitializer(ts, prop.name.expression)) && isPureInitializer(ts, prop.initializer)
      }
      if (ts.isShorthandPropertyAssignment(prop)) return true
      if (ts.isSpreadAssignment(prop)) return isPureInitializer(ts, prop.expression)
      return ts.isMethodDeclaration(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)
    })
  }
  return false
}

/**
 * Parses a JS/TS file's top-level runtime bindings, exports, re-exports, and
 * intra-file dependency graph.
 */
export function analyzeModule(ts, filePath, text, includeTokens = false) {
  const sf = createSourceFile(ts, filePath, text)
  if (hasParseErrors(sf)) return { bailout: true }

  /** @type {Map<string, { tokens: string[], refs: Set<string>, writes: Set<string>, pure: boolean, isCallableDecl: boolean }>} */
  const locals = new Map()
  /** @type {Set<string>} */
  const typeNames = new Set()
  /** @type {Map<string, string>} exportName -> localName */
  const exportedLocals = new Map()
  /** @type {Map<string, { spec: string, imported: string }>} exportName -> source */
  const reExportFrom = new Map()
  /** @type {Map<string, string>} exportName -> spec */
  const reExportNamespace = new Map()
  /** @type {Set<string>} */
  const exportStars = new Set()
  /** @type {string[]} */
  const sideEffectTokens = []
  /** @type {Set<string>} */
  const sideEffectRefs = new Set()
  /** @type {Set<string>} */
  const sideEffectWrites = new Set()
  /** @type {Map<string, Array<{ local: string, imported: string }>>} spec -> bindings */
  const importsBySpec = new Map()

  const tokOf = (start, end) => (includeTokens ? canonicalTokens(ts, text, start, end, filePath) : '')

  const addLocal = (name, tok, refs, writes, pure, isCallableDecl = false) => {
    let entry = locals.get(name)
    if (!entry) {
      entry = { tokens: [], refs: new Set(), writes: new Set(), pure: true, isCallableDecl }
      locals.set(name, entry)
    }
    entry.tokens.push(tok)
    for (const r of refs) {
      if (r !== name) entry.refs.add(r)
    }
    for (const w of writes) entry.writes.add(w)
    if (!pure) entry.pure = false
    if (!isCallableDecl) entry.isCallableDecl = false
  }

  for (const stmt of sf.statements) {
    if (ts.isEmptyStatement(stmt)) continue
    if (hasModifier(ts, stmt, ts.SyntaxKind.DeclareKeyword)) {
      if (stmt.name && ts.isIdentifier(stmt.name)) typeNames.add(stmt.name.text)
      continue
    }
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      typeNames.add(stmt.name.text)
      continue
    }
    if (ts.isImportDeclaration(stmt)) {
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) return { bailout: true }
      const spec = stmt.moduleSpecifier.text
      const clause = stmt.importClause
      if (!clause) {
        sideEffectTokens.push(includeTokens ? tokOf(stmt.pos, stmt.end) : 'side-effect')
        continue
      }
      if (clause.isTypeOnly) continue
      const recordImport = (local, imported) => {
        let list = importsBySpec.get(spec)
        if (!list) {
          list = []
          importsBySpec.set(spec, list)
        }
        list.push({ local, imported })
        addLocal(local, `import:${spec}:${imported}`, new Set(), new Set(), true)
      }
      if (clause.name) recordImport(clause.name.text, 'default')
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          recordImport(clause.namedBindings.name.text, '*')
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const local = el.name.text
            const imported = el.propertyName ? el.propertyName.text : local
            recordImport(local, imported)
          }
        }
      }
      continue
    }
    if (ts.isVariableStatement(stmt)) {
      const isExported = hasModifier(ts, stmt, ts.SyntaxKind.ExportKeyword)
      const flagKey = (stmt.declarationList.flags & ts.NodeFlags.Const) ? 'const'
        : (stmt.declarationList.flags & ts.NodeFlags.Let) ? 'let' : 'var'
      for (const decl of stmt.declarationList.declarations) {
        const names = []
        collectBindingNames(ts, decl.name, names)
        const refs = new Set()
        const writes = new Set()
        if (decl.initializer) collectValueRefs(ts, decl.initializer, refs, writes)
        const tok = includeTokens ? `${flagKey}:${tokOf(decl.pos, decl.end)}` : ''
        const pure = isPureInitializer(ts, decl.initializer)
        for (const name of names) {
          addLocal(name, tok, refs, writes, pure)
          if (isExported) exportedLocals.set(name, name)
        }
      }
      continue
    }
    if (ts.isFunctionDeclaration(stmt)) {
      if (!stmt.body) {
        if (stmt.name) typeNames.add(stmt.name.text)
        continue
      }
      const isExported = hasModifier(ts, stmt, ts.SyntaxKind.ExportKeyword)
      const isDefault = hasModifier(ts, stmt, ts.SyntaxKind.DefaultKeyword)
      const name = stmt.name ? stmt.name.text : '__default__'
      const refs = new Set()
      const writes = new Set()
      collectValueRefs(ts, stmt, refs, writes)
      const tok = tokOf(stmt.pos, stmt.end)
      addLocal(name, tok, refs, writes, true, true)
      if (isDefault) exportedLocals.set('default', name)
      else if (isExported) exportedLocals.set(name, name)
      continue
    }
    if (ts.isClassDeclaration(stmt)) {
      const isExported = hasModifier(ts, stmt, ts.SyntaxKind.ExportKeyword)
      const isDefault = hasModifier(ts, stmt, ts.SyntaxKind.DefaultKeyword)
      const name = stmt.name ? stmt.name.text : '__default__'
      const refs = new Set()
      const writes = new Set()
      collectValueRefs(ts, stmt, refs, writes)
      const tok = tokOf(stmt.pos, stmt.end)
      const pure = isPureClassLike(ts, stmt)
      addLocal(name, tok, refs, writes, pure, true)
      if (!pure) {
        for (const r of refs) sideEffectRefs.add(r)
        sideEffectTokens.push(includeTokens ? tok : 'side-effect')
      }
      if (isDefault) exportedLocals.set('default', name)
      else if (isExported) exportedLocals.set(name, name)
      continue
    }
    if (ts.isEnumDeclaration(stmt)) {
      const isExported = hasModifier(ts, stmt, ts.SyntaxKind.ExportKeyword)
      const name = stmt.name.text
      const refs = new Set()
      const writes = new Set()
      collectValueRefs(ts, stmt, refs, writes)
      const tok = tokOf(stmt.pos, stmt.end)
      const pure = stmt.members.every((m) => isPureInitializer(ts, m.initializer))
      addLocal(name, tok, refs, writes, pure, true)
      if (isExported) exportedLocals.set(name, name)
      continue
    }
    if (ts.isExportAssignment(stmt)) {
      if (stmt.isExportEquals) return { bailout: true }
      const refs = new Set()
      const writes = new Set()
      collectValueRefs(ts, stmt.expression, refs, writes)
      const tok = tokOf(stmt.pos, stmt.end)
      addLocal('__default__', tok, refs, writes, isPureInitializer(ts, stmt.expression))
      exportedLocals.set('default', '__default__')
      continue
    }
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue
      const spec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : null
      if (stmt.moduleSpecifier && !spec) return { bailout: true }
      if (!stmt.exportClause) {
        if (!spec) return { bailout: true }
        exportStars.add(spec)
        continue
      }
      if (ts.isNamespaceExport(stmt.exportClause)) {
        if (!spec) return { bailout: true }
        reExportNamespace.set(stmt.exportClause.name.text, spec)
        continue
      }
      if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue
          const exported = el.name.text
          const orig = el.propertyName ? el.propertyName.text : exported
          if (spec) {
            reExportFrom.set(exported, { spec, imported: orig })
          } else {
            exportedLocals.set(exported, orig)
          }
        }
        continue
      }
      return { bailout: true }
    }
    // Any other top-level statement (expressions, control flow, runtime namespaces, etc.)
    // can run module-init side effects.
    if (ts.isModuleDeclaration(stmt)) return { bailout: true }
    collectValueRefs(ts, stmt, sideEffectRefs, sideEffectWrites)
    sideEffectTokens.push(includeTokens ? tokOf(stmt.pos, stmt.end) : 'side-effect')
  }

  // Drop local `export { Foo }` entries that only name pure type declarations.
  for (const [expName, localName] of [...exportedLocals]) {
    if (!locals.has(localName) && typeNames.has(localName)) {
      exportedLocals.delete(expName)
    }
  }

  return {
    bailout: false,
    locals,
    typeNames,
    exportedLocals,
    reExportFrom,
    reExportNamespace,
    exportStars,
    sideEffectTokens,
    sideEffectRefs,
    sideEffectWrites,
    importsBySpec,
  }
}

/**
 * Builds the intra-file propagation graph (`dep -> Set<dependent>`) from one or more
 * module analyses, including mutation edges (`writer -> mutatedLocal`) and reverse
 * alias edges through mutated variable bindings.
 */
function buildIntraDeps(analyses) {
  const deps = new Map()
  const addEdge = (from, to) => {
    if (from === to) return
    let set = deps.get(from)
    if (!set) {
      set = new Set()
      deps.set(from, set)
    }
    set.add(to)
  }
  for (const analysis of analyses) {
    const writtenQueue = []
    for (const [name, entry] of analysis.locals) {
      for (const ref of entry.refs) {
        if (analysis.locals.has(ref)) addEdge(ref, name)
      }
      for (const written of entry.writes) {
        if (analysis.locals.has(written)) {
          addEdge(name, written)
          writtenQueue.push(written)
        }
      }
    }
    const seenWritten = new Set(writtenQueue)
    while (writtenQueue.length > 0) {
      const cur = writtenQueue.pop()
      const entry = analysis.locals.get(cur)
      if (!entry || entry.isCallableDecl) continue
      for (const ref of entry.refs) {
        if (!analysis.locals.has(ref)) continue
        addEdge(cur, ref)
        if (!seenWritten.has(ref)) {
          seenWritten.add(ref)
          writtenQueue.push(ref)
        }
      }
    }
  }
  return deps
}

function propagateLocals(seeds, intraDeps) {
  const dirty = new Set(seeds)
  const queue = [...seeds]
  while (queue.length > 0) {
    const cur = queue.pop()
    const nexts = intraDeps.get(cur)
    if (!nexts) continue
    for (const next of nexts) {
      if (!dirty.has(next)) {
        dirty.add(next)
        queue.push(next)
      }
    }
  }
  return dirty
}

/**
 * Given a module analysis and a set of locally dirty imported binding names, returns
 * the set of exported symbol names affected within this module, or `ALL_SYMBOLS` if
 * the module has top-level side effects or cannot be analyzed safely.
 */
export function propagateThroughModule(analysis, dirtyLocalNames) {
  if (!analysis || analysis.bailout || analysis.sideEffectTokens.length > 0) return ALL_SYMBOLS
  const intraDeps = buildIntraDeps([analysis])
  const dirtyLocals = propagateLocals(dirtyLocalNames, intraDeps)

  // If a dirty local flows into a non-pure unexported binding with no exported dependent,
  // it may trigger a module-init side effect; fall back conservatively.
  const reachableFromExports = new Set()
  const revDeps = new Map()
  for (const [name, entry] of analysis.locals) {
    for (const ref of entry.refs) {
      if (!analysis.locals.has(ref)) continue
      let list = revDeps.get(name)
      if (!list) { list = []; revDeps.set(name, list) }
      list.push(ref)
    }
  }
  const expQueue = [...analysis.exportedLocals.values()]
  for (const v of expQueue) reachableFromExports.add(v)
  while (expQueue.length > 0) {
    const cur = expQueue.pop()
    for (const dep of revDeps.get(cur) ?? []) {
      if (!reachableFromExports.has(dep)) {
        reachableFromExports.add(dep)
        expQueue.push(dep)
      }
    }
  }
  for (const name of dirtyLocals) {
    const entry = analysis.locals.get(name)
    if (entry && !entry.pure && !reachableFromExports.has(name)) return ALL_SYMBOLS
  }

  const out = new Set()
  for (const [expName, localName] of analysis.exportedLocals) {
    if (dirtyLocals.has(localName)) out.add(expName)
  }
  return out
}

/**
 * Computes all exported runtime symbol names of a file (following `export * from`),
 * or returns `ALL_SYMBOLS` if any part cannot be resolved statically.
 */
export function collectExportedValueSymbols(ts, filePath, getFileText, resolveSpec, seen = new Set()) {
  if (seen.has(filePath)) return new Set()
  seen.add(filePath)
  const text = getFileText(filePath)
  if (typeof text !== 'string') return ALL_SYMBOLS
  const analysis = analyzeModule(ts, filePath, text)
  if (analysis.bailout || analysis.sideEffectTokens.length > 0) return ALL_SYMBOLS
  const symbols = new Set([
    ...analysis.exportedLocals.keys(),
    ...analysis.reExportFrom.keys(),
    ...analysis.reExportNamespace.keys(),
  ])
  for (const spec of analysis.exportStars) {
    const target = resolveSpec(filePath, spec)
    if (!target) return ALL_SYMBOLS
    const nested = collectExportedValueSymbols(ts, target, getFileText, resolveSpec, seen)
    if (nested === ALL_SYMBOLS) return ALL_SYMBOLS
    for (const sym of nested) symbols.add(sym)
  }
  return symbols
}

/**
 * Compares HEAD and staged versions of `filePath` and returns either `ALL_SYMBOLS`
 * (conservative fallback) or the `Set<string>` of runtime exported symbols whose
 * definitions or dependencies changed.
 */
export function diffChangedValueExports(ts, filePath, headText, currText, { getHeadText, getCurrText, resolveSpec }) {
  const head = analyzeModule(ts, filePath, headText, true)
  const curr = analyzeModule(ts, filePath, currText, true)
  if (head.bailout || curr.bailout) return ALL_SYMBOLS
  if (head.sideEffectTokens.join('\n') !== curr.sideEffectTokens.join('\n')) return ALL_SYMBOLS

  const directChangedLocals = new Set()
  const allLocalNames = new Set([...head.locals.keys(), ...curr.locals.keys()])
  for (const name of allLocalNames) {
    const h = head.locals.get(name)
    const c = curr.locals.get(name)
    if (!h || !c || h.tokens.join('\n') !== c.tokens.join('\n')) {
      directChangedLocals.add(name)
    }
  }

  const intraDeps = buildIntraDeps([head, curr])
  const dirtyLocals = propagateLocals(directChangedLocals, intraDeps)

  // If a top-level side-effect statement reads or writes any changed/dirty local,
  // module initialization behavior may have changed -> fall back conservatively.
  for (const ref of head.sideEffectRefs) {
    if (dirtyLocals.has(ref)) return ALL_SYMBOLS
  }
  for (const ref of curr.sideEffectRefs) {
    if (dirtyLocals.has(ref)) return ALL_SYMBOLS
  }

  const changedExports = new Set()
  const allExpLocals = new Set([...head.exportedLocals.keys(), ...curr.exportedLocals.keys()])
  for (const expName of allExpLocals) {
    const hLocal = head.exportedLocals.get(expName)
    const cLocal = curr.exportedLocals.get(expName)
    if (hLocal !== cLocal || (hLocal && dirtyLocals.has(hLocal)) || (cLocal && dirtyLocals.has(cLocal))) {
      changedExports.add(expName)
    }
  }

  // If any dirty unexported local has no exported dependent (in head or curr) and is
  // not obviously pure, it could execute a module-load side effect -> fall back.
  const exportedTargets = new Set([...head.exportedLocals.values(), ...curr.exportedLocals.values()])
  for (const name of dirtyLocals) {
    const h = head.locals.get(name)
    const c = curr.locals.get(name)
    const maybeImpure = (h && !h.pure) || (c && !c.pure)
    if (!maybeImpure) continue
    const reached = propagateLocals([name], intraDeps)
    let reachesExport = false
    for (const r of reached) {
      if (exportedTargets.has(r)) { reachesExport = true; break }
    }
    if (!reachesExport) return ALL_SYMBOLS
  }

  const allReExpFrom = new Set([...head.reExportFrom.keys(), ...curr.reExportFrom.keys()])
  for (const expName of allReExpFrom) {
    const h = head.reExportFrom.get(expName)
    const c = curr.reExportFrom.get(expName)
    if (!h || !c || h.spec !== c.spec || h.imported !== c.imported) {
      changedExports.add(expName)
    }
  }

  const allReExpNs = new Set([...head.reExportNamespace.keys(), ...curr.reExportNamespace.keys()])
  for (const ns of allReExpNs) {
    if (head.reExportNamespace.get(ns) !== curr.reExportNamespace.get(ns)) {
      changedExports.add(ns)
    }
  }

  for (const spec of head.exportStars) {
    if (curr.exportStars.has(spec)) continue
    const target = resolveSpec(filePath, spec)
    if (!target) return ALL_SYMBOLS
    const syms = collectExportedValueSymbols(ts, target, getHeadText, resolveSpec)
    if (syms === ALL_SYMBOLS) return ALL_SYMBOLS
    for (const s of syms) changedExports.add(s)
  }
  for (const spec of curr.exportStars) {
    if (head.exportStars.has(spec)) continue
    const target = resolveSpec(filePath, spec)
    if (!target) return ALL_SYMBOLS
    const syms = collectExportedValueSymbols(ts, target, getCurrText, resolveSpec)
    if (syms === ALL_SYMBOLS) return ALL_SYMBOLS
    for (const s of syms) changedExports.add(s)
  }

  return changedExports
}

const DYNAMIC_IMPORT_HINT_RE = /(?:import\s*\(|require\s*\(|vi\.(?:(?:do)?[Mm]ock|importActual|importMock)\s*\()/

/**
 * Parses all runtime import and re-export edges out of a JS/TS file. Pure `import type`
 * and `export type` declarations are omitted because Vitest erases them at runtime.
 */
export function parseRuntimeEdges(ts, filePath, text) {
  const sf = createSourceFile(ts, filePath, text)
  if (hasParseErrors(sf)) return { bailout: true, edges: [] }

  /** @type {Array<{ spec: string, kind: 'all' | 'named' | 'reexport-star' | 'reexport-ns' | 'reexport-named', bindings?: Array<{ local: string, imported: string }>, exported?: string, pairs?: Array<{ imported: string, exported: string }> }>} */
  const edges = []

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) return { bailout: true, edges: [] }
      const spec = stmt.moduleSpecifier.text
      const clause = stmt.importClause
      if (!clause) {
        edges.push({ spec, kind: 'all' })
        continue
      }
      if (clause.isTypeOnly) continue
      const bindings = []
      let hasNamespace = false
      if (clause.name) bindings.push({ local: clause.name.text, imported: 'default' })
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          hasNamespace = true
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const local = el.name.text
            const imported = el.propertyName ? el.propertyName.text : local
            bindings.push({ local, imported })
          }
        }
      }
      if (hasNamespace) edges.push({ spec, kind: 'all' })
      if (bindings.length > 0) edges.push({ spec, kind: 'named', bindings })
      continue
    }

    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
      if (stmt.isTypeOnly) continue
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) return { bailout: true, edges: [] }
      const spec = stmt.moduleSpecifier.text
      if (!stmt.exportClause) {
        edges.push({ spec, kind: 'reexport-star' })
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        edges.push({ spec, kind: 'reexport-ns', exported: stmt.exportClause.name.text })
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const pairs = []
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue
          const exported = el.name.text
          const imported = el.propertyName ? el.propertyName.text : exported
          pairs.push({ imported, exported })
        }
        if (pairs.length > 0) edges.push({ spec, kind: 'reexport-named', pairs })
      }
    }
  }

  if (DYNAMIC_IMPORT_HINT_RE.test(text)) {
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length > 0) {
        const first = node.arguments[0]
        const spec = ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : null
        if (spec) {
          const callee = node.expression
          const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword
          const isRequire = ts.isIdentifier(callee) && callee.text === 'require'
          const isViMock = ts.isPropertyAccessExpression(callee)
            && ts.isIdentifier(callee.expression)
            && callee.expression.text === 'vi'
            && (callee.name.text === 'mock' || callee.name.text === 'doMock' || callee.name.text === 'importActual' || callee.name.text === 'importMock')
          if (isDynamicImport || isRequire || isViMock) {
            edges.push({ spec, kind: 'all' })
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    ts.forEachChild(sf, visit)
  }

  return { bailout: false, edges }
}

/**
 * Reads an optional HEAD file from either an in-memory map/object or a directory on disk.
 */
export function readHeadFile(relPosix, options) {
  if (options.headFiles) {
    if (options.headFiles instanceof Map) {
      if (options.headFiles.has(relPosix)) return options.headFiles.get(relPosix)
    } else if (Object.prototype.hasOwnProperty.call(options.headFiles, relPosix)) {
      return options.headFiles[relPosix]
    }
  }
  if (options.headFilesDir) {
    const candidate = path.join(options.headFilesDir, relPosix)
    try {
      if (existsSync(candidate)) return readFileSync(candidate, 'utf8')
    } catch {
      return undefined
    }
  }
  return undefined
}
