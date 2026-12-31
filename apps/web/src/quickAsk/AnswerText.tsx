import { memo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ScrollFade } from '../components/ui/ScrollFade'

/**
 * An answer in the quick ask window. Leaner than the chat's Markdown on purpose: the bot
 * read an untrusted picture, so nothing in its answer loads from the web, no image and no
 * link title. A link opens only when it is clicked.
 */
const parts: Components = {
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  strong: ({ children }) => <strong className="font-medium">{children}</strong>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 first:mt-0 last:mb-0 marker:text-dim">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="my-2 list-decimal space-y-1 pl-5 first:mt-0 last:mb-0 marker:text-dim">{children}</ol>,
  h1: Heading, h2: Heading, h3: Heading, h4: Heading, h5: Heading, h6: Heading,
  a: ({ children, href }) => <a href={href} title={href} target="_blank" rel="noreferrer" className="underline underline-offset-2">{children}</a>,
  img: ({ alt }) => <>{alt}</>,
  code: ({ children }) => <code className="rounded-sm bg-user-bg px-1 py-0.5 font-mono text-[0.88em]">{children}</code>,
  pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded-lg bg-user-bg px-3 py-2 text-[13px] leading-normal first:mt-0 last:mb-0 [&>code]:bg-transparent [&>code]:p-0">{children}</pre>,
  table: ({ children }) => <ScrollFade className="my-2"><table className="border-collapse text-[14px]">{children}</table></ScrollFade>,
  th: ({ children }) => <th className="border-b border-line py-1 pr-4 text-left font-medium">{children}</th>,
  td: ({ children }) => <td className="border-b border-line py-1 pr-4 align-top">{children}</td>,
}

function Heading({ children }: { children?: ReactNode }) {
  return <p className="mt-3 mb-1.5 font-medium first:mt-0">{children}</p>
}

export const AnswerText = memo(function AnswerText({ text }: { text: string }) {
  return (
    <div className="min-w-0 text-[15px] leading-normal [overflow-wrap:anywhere] select-text">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={parts}>{text}</ReactMarkdown>
    </div>
  )
})
