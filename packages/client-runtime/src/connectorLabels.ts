import { CONNECT_APPS } from '@manor/contracts'

/**
 * How a connector call reads in prose. Every tool of Manor's own and default connectors
 * has a fixed label here; any other tool gets one built from the connector's name and the
 * tool's own ("Used Linear: list issues"). The exact tool name stands in the opened row.
 */
interface Connector {
  /** How the fallback names it, for a tool that has no label yet. */
  name: string
  /**
   * Running words, finished words, then the tools they stand for. Tools share a line only
   * when a reader need not tell them apart.
   */
  labels: readonly (readonly [running: string, finished: string, ...tools: string[]])[]
}

const CONNECTORS: Readonly<Record<string, Connector>> = {
  computer: {
    name: 'Computer',
    labels: [
      ['Checking open apps', 'Checked open apps', 'list_apps'],
      ['Checking open windows', 'Checked open windows', 'list_windows'],
      ['Looking at a window', 'Looked at a window', 'get_window_state'],
      ['Looking closer at a window', 'Looked closer at a window', 'zoom'],
      ['Opening an app', 'Opened an app', 'launch_app'],
      ['Clicking in an app', 'Clicked in an app', 'click'],
      ['Dragging in an app', 'Dragged in an app', 'drag'],
      ['Typing in an app', 'Typed in an app', 'type_text'],
      ['Pressing keys in an app', 'Pressed keys in an app', 'press_key', 'hotkey'],
      ['Scrolling in an app', 'Scrolled in an app', 'scroll'],
      ['Choosing from a menu', 'Chose from a menu', 'invoke_menu'],
    ],
  },
  'codex-computer': {
    name: 'Computer',
    labels: [
      ['Working on your Mac', 'Worked on your Mac', 'js'],
      ['Restarting computer control', 'Restarted computer control', 'js_reset'],
    ],
  },
  browser: {
    name: 'Browser',
    labels: [
      ['Filling in a saved login', 'Filled in a saved login', 'browser_fill_login'],
    ],
  },
  canvas: {
    name: 'Canvas',
    labels: [
      ['Reading the canvas', 'Read the canvas', 'read_canvas'],
      ['Drawing on the canvas', 'Drew on the canvas', 'write_frame'],
      ['Editing the canvas', 'Edited the canvas', 'edit_layers'],
      ['Removing a frame from the canvas', 'Removed a frame from the canvas', 'remove_frame'],
      ['Looking at the canvas', 'Looked at the canvas', 'view_frame'],
    ],
  },
  mail: {
    name: 'Mail',
    labels: [
      ['Searching mail', 'Searched mail', 'mail_search'],
      ['Reading mail', 'Read mail', 'mail_read'],
      ['Drafting a mail', 'Drafted a mail', 'mail_draft'],
    ],
  },
  mail_triage: {
    name: 'Mail',
    labels: [
      ['Labelling a mail', 'Labelled a mail', 'mail_set_label'],
    ],
  },
  calendar: {
    name: 'Calendar',
    labels: [
      ['Checking which calendars you have', 'Checked which calendars you have', 'list_calendars'],
      ['Checking the calendar', 'Checked the calendar', 'list_events'],
      ['Looking for free time', 'Looked for free time', 'find_free_time'],
      ['Adding a calendar event', 'Added a calendar event', 'create_event'],
    ],
  },
  'apple-reminders': {
    name: 'Apple Reminders',
    labels: [
      ['Checking reminder lists', 'Checked reminder lists', 'list_reminder_lists'],
      ['Checking reminders', 'Checked reminders', 'list_reminders'],
      ['Adding a reminder', 'Added a reminder', 'create_reminder'],
      ['Completing a reminder', 'Completed a reminder', 'complete_reminder'],
      ['Deleting a reminder', 'Deleted a reminder', 'delete_reminder'],
    ],
  },
  paper: {
    name: 'Paper',
    labels: [
      ['Checking Paper files', 'Checked Paper files', 'list_files', 'list_resources'],
      ['Opening a Paper file', 'Opened a Paper file', 'open_file'],
      ['Creating a Paper file', 'Created a Paper file', 'create_file'],
      ['Creating a Paper folder', 'Created a Paper folder', 'create_folder'],
      ['Adding a page in Paper', 'Added a page in Paper', 'create_page'],
      ['Changing pages in Paper', 'Changed pages in Paper', 'update_pages', 'arrange_pages'],
      ['Moving Paper files', 'Moved Paper files', 'move_resources'],
      ['Renaming a Paper file', 'Renamed a Paper file', 'rename_resource'],
      ['Archiving Paper files', 'Archived Paper files', 'archive_resources'],
      ['Restoring Paper files', 'Restored Paper files', 'unarchive_resources'],
      ['Reading the Paper guide', 'Read the Paper guide', 'get_guide'],
      ['Looking at a Paper design', 'Looked at a Paper design', 'get_screenshot', 'get_fill_image'],
      ['Reading a Paper design', 'Read a Paper design', 'get_basic_info', 'get_selection', 'get_node_info', 'get_children', 'get_jsx', 'get_tree_summary', 'get_computed_styles', 'find_nodes'],
      ['Checking fonts in Paper', 'Checked fonts in Paper', 'get_font_family_info'],
      ['Reading design tokens in Paper', 'Read design tokens in Paper', 'get_tokens'],
      ['Changing design tokens in Paper', 'Changed design tokens in Paper', 'create_tokens', 'set_tokens'],
      ['Reading comments in Paper', 'Read comments in Paper', 'list_comment_threads', 'get_comment_thread', 'list_comment_thread_authors'],
      ['Updating a comment in Paper', 'Updated a comment in Paper', 'set_comment_thread_status'],
      ['Exporting from Paper', 'Exported from Paper', 'export', 'export_combined_pdf'],
      ['Adding an artboard in Paper', 'Added an artboard in Paper', 'create_artboard'],
      ['Designing in Paper', 'Designed in Paper', 'write_html'],
      ['Editing a Paper design', 'Edited a Paper design', 'set_text_content', 'rename_nodes', 'update_styles', 'duplicate_nodes', 'move_nodes'],
      ['Deleting layers in Paper', 'Deleted layers in Paper', 'delete_nodes'],
      ['Finishing up in Paper', 'Finished up in Paper', 'finish_working_on_nodes'],
    ],
  },
  figma: {
    name: 'Figma',
    labels: [
      ['Looking at a Figma design', 'Looked at a Figma design', 'get_screenshot'],
      ['Reading a Figma design', 'Read a Figma design', 'get_design_context', 'get_metadata', 'get_motion_context', 'get_interaction_context', 'get_figjam'],
      ['Reading design variables in Figma', 'Read design variables in Figma', 'get_variable_defs'],
      ['Working in Figma', 'Worked in Figma', 'use_figma'],
      ['Creating a Figma design', 'Created a Figma design', 'generate_figma_design', 'html_to_figma', 'send_code_to_figma'],
      ['Creating a Figma file', 'Created a Figma file', 'create_new_file'],
      ['Saving a version in Figma', 'Saved a version in Figma', 'save_file_version'],
      ['Creating a Figma branch', 'Created a Figma branch', 'create_branch'],
      ['Drawing a diagram in Figma', 'Drew a diagram in Figma', 'generate_diagram'],
      ['Making an image in Figma', 'Made an image in Figma', 'generate_image', 'generate_vector_illustration'],
      ['Uploading files to Figma', 'Uploaded files to Figma', 'upload_assets', 'weave_upload_asset'],
      ['Downloading files from Figma', 'Downloaded files from Figma', 'download_assets'],
      ['Exporting a video from Figma', 'Exported a video from Figma', 'export_video'],
      ['Searching the design system in Figma', 'Searched the design system in Figma', 'search_design_system'],
      ['Checking design libraries in Figma', 'Checked design libraries in Figma', 'get_libraries', 'get_library_guidelines', 'list_library_guidelines'],
      ['Updating library guidelines in Figma', 'Updated library guidelines in Figma', 'update_library_guidelines'],
      ['Reading comments in Figma', 'Read comments in Figma', 'get_comments'],
      ['Updating a comment in Figma', 'Updated a comment in Figma', 'set_comment_resolved_state'],
      ['Checking code links in Figma', 'Checked code links in Figma', 'get_code_connect_map', 'get_code_connect_suggestions', 'get_context_for_code_connect', 'list_file_components_for_code_connect'],
      ['Linking code to Figma', 'Linked code to Figma', 'add_code_connect_map', 'send_code_connect_mappings'],
      ['Checking Figma shaders', 'Checked Figma shaders', 'list_file_shaders', 'list_shaders', 'get_shader'],
      ['Creating a Figma shader', 'Created a Figma shader', 'create_shader'],
      ['Updating a Figma shader', 'Updated a Figma shader', 'update_shader'],
      ['Checking Figma plugins', 'Checked Figma plugins', 'list_generative_plugins', 'get_generative_plugin'],
      ['Creating a Figma plugin', 'Created a Figma plugin', 'create_generative_plugin'],
      ['Updating a Figma plugin', 'Updated a Figma plugin', 'update_generative_plugin'],
      ['Creating a Figma skill', 'Created a Figma skill', 'create_custom_skill'],
      ['Updating a Figma skill', 'Updated a Figma skill', 'edit_custom_skill'],
      ['Checking the Figma account', 'Checked the Figma account', 'whoami'],
      ['Connecting to a Figma file', 'Connected to a Figma file', 'create_session'],
      ['Sending feedback to Figma', 'Sent feedback to Figma', 'send_feedback'],
      ['Checking Figma Weave', 'Checked Figma Weave', 'weave_list_tools', 'weave_get_tool_inputs', 'weave_get_tool_run_output', 'weave_find_model', 'weave_get_model_run_output', 'weave_get_node_catalog', 'weave_get_workflow', 'weave_search_workspace'],
      ['Running Figma Weave', 'Ran Figma Weave', 'weave_run_tool', 'weave_run_model'],
      ['Building a workflow in Figma Weave', 'Built a workflow in Figma Weave', 'weave_build_workflow'],
      ['Cancelling a Figma Weave run', 'Cancelled a Figma Weave run', 'weave_cancel_tool_run'],
      ['Reporting to Figma Weave', 'Reported to Figma Weave', 'weave_request_report'],
    ],
  },
  supabase: {
    name: 'Supabase',
    labels: [
      ['Searching the Supabase docs', 'Searched the Supabase docs', 'search_docs'],
      ['Checking Supabase organizations', 'Checked Supabase organizations', 'list_organizations', 'get_organization'],
      ['Checking Supabase projects', 'Checked Supabase projects', 'list_projects', 'get_project', 'get_project_url'],
      ['Reading Supabase app keys', 'Read Supabase app keys', 'get_publishable_keys'],
      ['Checking Supabase costs', 'Checked Supabase costs', 'get_cost'],
      ['Confirming Supabase costs', 'Confirmed Supabase costs', 'confirm_cost'],
      ['Creating a Supabase project', 'Created a Supabase project', 'create_project'],
      ['Pausing a Supabase project', 'Paused a Supabase project', 'pause_project'],
      ['Restoring a Supabase project', 'Restored a Supabase project', 'restore_project'],
      ['Checking the database', 'Checked the database', 'list_tables', 'list_extensions', 'list_migrations'],
      ['Changing the database structure', 'Changed the database structure', 'apply_migration'],
      ['Running a database query', 'Ran a database query', 'execute_sql'],
      ['Reading Supabase logs', 'Read Supabase logs', 'query_logs', 'get_logs'],
      ['Checking Supabase for problems', 'Checked Supabase for problems', 'get_advisors', 'get_issues'],
      ['Creating types from the database', 'Created types from the database', 'generate_typescript_types'],
      ['Checking Supabase functions', 'Checked Supabase functions', 'list_edge_functions', 'get_edge_function'],
      ['Publishing a Supabase function', 'Published a Supabase function', 'deploy_edge_function'],
      ['Checking database branches', 'Checked database branches', 'list_branches'],
      ['Creating a database branch', 'Created a database branch', 'create_branch'],
      ['Deleting a database branch', 'Deleted a database branch', 'delete_branch'],
      ['Merging a database branch', 'Merged a database branch', 'merge_branch'],
      ['Resetting a database branch', 'Reset a database branch', 'reset_branch'],
      ['Updating a database branch', 'Updated a database branch', 'rebase_branch'],
      ['Checking Supabase notebooks', 'Checked Supabase notebooks', 'list_notebooks', 'get_notebook'],
      ['Creating a Supabase notebook', 'Created a Supabase notebook', 'create_notebook'],
      ['Running a Supabase notebook', 'Ran a Supabase notebook', 'run_notebook'],
      ['Deleting a Supabase notebook', 'Deleted a Supabase notebook', 'delete_notebook'],
      ['Sending feedback to Supabase', 'Sent feedback to Supabase', 'submit_feedback'],
      ['Deleting feedback to Supabase', 'Deleted feedback to Supabase', 'delete_feedback'],
    ],
  },
  composio: {
    name: 'Composio',
    labels: [
      ['Using Composio', 'Used Composio', 'COMPOSIO_MULTI_EXECUTE_TOOL'],
      ['Finding Composio tools', 'Found Composio tools', 'COMPOSIO_SEARCH_TOOLS'],
      ['Checking how a Composio tool works', 'Checked how a Composio tool works', 'COMPOSIO_GET_TOOL_SCHEMAS'],
      ['Managing app connections', 'Managed app connections', 'COMPOSIO_MANAGE_CONNECTIONS'],
      ['Running a command in Composio', 'Ran a command in Composio', 'COMPOSIO_REMOTE_BASH_TOOL'],
      ['Running a script in Composio', 'Ran a script in Composio', 'COMPOSIO_REMOTE_WORKBENCH'],
    ],
  },
  manor: {
    name: 'Manor',
    labels: [
      ['Reporting done', 'Reported done', 'goal_reached'],
      ['Reacting', 'Reacted', 'react'],
      ['Updating the status', 'Updated the status', 'set_session_status'],
      ['Writing its instructions', 'Wrote its instructions', 'write_instructions'],
      ['Suggesting an instruction', 'Suggested an instruction', 'offer_instructions_line'],
      ['Updating project notes', 'Updated project notes', 'update_project_file'],
      ['Updating its notes', 'Updated its notes', 'update_notes'],
      ['Using the mail filter', 'Used the mail filter', 'update_mail_filter'],
      ['Starting a helper', 'Started a helper', 'delegate_task', 'codex_subagent'],
      ['Checking on a helper', 'Checked on a helper', 'task_result'],
      ['Cancelling a helper', 'Cancelled a helper', 'task_cancel'],
      ['Checking helper models', 'Checked helper models', 'subagent_capabilities'],
      ['Messaging a Session', 'Messaged a Session', 'send_to_session'],
      ['Reading a Session', 'Read a Session', 'read_session'],
      ['Reporting to the project', 'Reported to the project', 'report_to_project'],
      ['Answering a Session', 'Answered a Session', 'answer_session_question'],
      ['Passing the review', 'Passed the review', 'review_passed'],
      ['Asking you', 'Asked you', 'ask_user'],
      ['Asking you for a private value', 'Asked you for a private value', 'request_secret'],
      ['Drafting a message', 'Drafted a message', 'prepare_outbound_draft'],
      ['Messaging a bot', 'Messaged a bot', 'message_bot'],
      ['Delivering a file', 'Delivered a file', 'deliver_file'],
    ],
  },
  work: {
    name: 'Manor',
    labels: [
      ['Proposing a Session', 'Proposed a Session', 'start_work'],
      ['Planning a Track', 'Planned a Track', 'plan_track'],
      ['Dropping a Session', 'Dropped a Session', 'drop_session'],
      ['Ordering Sessions', 'Ordered Sessions', 'order_sessions'],
    ],
  },
  routines: {
    name: 'Scheduled tasks',
    labels: [
      ['Checking routines', 'Checked routines', 'routine_list'],
      ['Checking routine runs', 'Checked routine runs', 'routine_runs'],
      ['Cancelling a routine', 'Cancelled a routine', 'routine_cancel'],
    ],
  },
  artifacts: {
    name: 'mymind',
    labels: [
      ['Searching mymind', 'Searched mymind', 'artifact_search'],
      ['Viewing mymind items', 'Viewed mymind items', 'artifact_view'],
    ],
  },
}

/** The calendar connectors offer the same tools, so they share one set of labels. */
const SAME_TOOLS: Readonly<Record<string, string>> = {
  'icloud-calendar': 'calendar',
  'apple-calendar': 'calendar',
  'google-calendar': 'calendar',
}

const LABELS: ReadonlyMap<string, readonly [string, string]> = new Map(
  Object.entries(CONNECTORS).flatMap(([server, { labels }]) =>
    labels.flatMap(([running, finished, ...tools]) =>
      tools.map((tool): [string, readonly [string, string]] => [`${server} ${tool}`, [running, finished]]))),
)

const NAMES: ReadonlyMap<string, string> = new Map([
  ...Object.entries(CONNECTORS).map(([server, { name }]): [string, string] => [server, name]),
  ...CONNECT_APPS.map(({ id, name }): [string, string] => [id, name]),
  ['icloud-calendar', 'iCloud Calendar'],
])

/** A connector call's two names, from `mcp__server__tool`; undefined for a provider's own tool. */
export function connectorCall(tool: string): { server: string; tool: string } | undefined {
  // Codex can hand over a qualified name without the prefix, as `server__tool` or `server.tool`.
  const match = /^(?:mcp__)?(.+?)__(.+)$/.exec(tool) ?? /^([\w-]+)\.([\w.-]+)$/.exec(tool)
  return match === null ? undefined : { server: match[1]!, tool: match[2]! }
}

/** The words of a technical name, without the one that says it is a connector: `list_mcp_issues` as "list issues". */
const nameWords = (name: string): string[] => name
  .replace(/([a-z\d])([A-Z])/g, '$1 $2')
  .split(/[^\p{L}\p{N}]+/u)
  .filter((word) => word !== '' && !/^mcp$/i.test(word))

const plainWords = (name: string): string => nameWords(name).join(' ').toLowerCase()

/** A provider's plugin names its server `plugin-<plugin>-<server>`, often the same word twice. */
const connectorName = (server: string): string => NAMES.get(server) ?? nameWords(server.replace(/^plugin-/, ''))
  .filter((word, index, words) => word !== words[index - 1])
  .map((word) => `${word[0]!.toUpperCase()}${word.slice(1)}`)
  .join(' ')

/** What a connector call does, in words a non-technical reader knows; undefined for any other tool. */
export function connectorLabel(tool: string, running: boolean): string | undefined {
  const call = connectorCall(tool)
  if (call === undefined) {
    // A call whose connector the provider did not name arrives as `MCP tool`, or bare `MCP`.
    const unnamed = /^mcp(?: (.+))?$/i.exec(tool)
    if (unnamed === null) return undefined
    const said = plainWords(unnamed[1] ?? '')
    return `${running ? 'Using' : 'Used'} a connector${said === '' ? '' : `: ${said}`}`
  }
  const named = LABELS.get(`${SAME_TOOLS[call.server] ?? call.server} ${call.tool}`)
  if (named !== undefined) return named[running ? 0 : 1]
  const name = connectorName(call.server)
  const words = plainWords(call.tool)
  // Many connectors repeat their own name in every tool: "Used Notion: search", not "notion search".
  const said = name !== '' && words.startsWith(`${name.toLowerCase()} `) ? words.slice(name.length + 1) : words
  return `${running ? 'Using' : 'Used'} ${name || 'a connector'}${said === '' ? '' : `: ${said}`}`
}
