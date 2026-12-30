/**
 * The tools as the settings list them, grouped. An entry can cover several tools that only make
 * sense together; they are turned on and off as one.
 */
export type ToolEntry = { names: string[]; title: string; detail: string };

export type ToolGroup = { title: string; footer?: string; tools: ToolEntry[] };

export const LOCAL_TOOL_GROUPS: ToolGroup[] = [
  {
    title: 'Questions',
    footer: 'The reply waits until you answer, in the question or with a message.',
    tools: [{ names: ['ask_user'], title: 'Ask you questions', detail: 'Clarify what you mean before going on' }],
  },
  {
    title: 'Plans & todo lists',
    footer: 'Plan mode (cycle to it with Shift+Tab or the mode button by the message box) has models research first and submit a plan for you to accept or refine. Accepting turns the plan into a goal.',
    tools: [
      { names: ['exit_plan_mode'], title: 'Submit plans', detail: 'In plan mode, propose a plan for your approval' },
      { names: ['todo_write'], title: 'Todo lists', detail: 'Track the steps of a longer task in a checklist you can see' },
    ],
  },
  {
    title: 'Study',
    footer:
      'Comes with the Study plugin. Study mode has replies tutor you step by step instead of handing over answers. You turn it on with /study; with this on, models also turn it on when you are learning, and off when you want straight answers. Once it is turned off in a chat, only you turn it back on.',
    tools: [
      {
        names: ['enter_study_mode', 'exit_study_mode'],
        title: 'Switch study mode',
        detail: 'Turn study mode on when you are learning a topic',
      },
    ],
  },
  {
    title: 'Goals',
    footer:
      'A goal keeps a reply going, turn after turn, until the work is done. You set one with /goal; these let models manage goals themselves. Without Finish goals, goals can’t keep the work going.',
    tools: [
      { names: ['goal_start'], title: 'Start goals', detail: 'Take on a big task as a goal and keep going until it is done' },
      { names: ['goal_edit'], title: 'Edit goals', detail: 'Reword the current goal as the work changes' },
      { names: ['goal_delete'], title: 'Delete goals', detail: 'Drop a goal that no longer applies' },
      { names: ['goal_done'], title: 'Finish goals', detail: 'Mark a goal achieved, or stop when it can’t be' },
    ],
  },
  {
    title: 'Workflows',
    footer: 'Create reusable graphs of agents, scripts and conditions. Only you can trust a version on this device.',
    tools: [
      { names: ['workflow_list', 'workflow_inspect', 'workflow_status', 'workflow_read'], title: 'Read workflows', detail: 'Inspect definitions, runs and what each step did' },
      { names: ['workflow_create', 'workflow_update'], title: 'Design workflows', detail: 'Create and edit workflow graphs' },
      { names: ['workflow_run', 'workflow_stop'], title: 'Run workflows', detail: 'Start a saved workflow in this chat, and stop runs' },
    ],
  },
  {
    title: 'Schedules',
    footer: 'Schedules run a prompt or workflow on their own at set times, on the device picked for each. You find them in the sidebar.',
    tools: [
      { names: ['schedule_list'], title: 'List schedules', detail: 'See your schedules and when they run next' },
      { names: ['schedule_create'], title: 'Create schedules', detail: 'Set up a task to run regularly or later' },
      { names: ['schedule_update'], title: 'Edit schedules', detail: 'Change, pause or resume a schedule' },
      { names: ['schedule_delete'], title: 'Delete schedules', detail: 'Remove a schedule from every device' },
    ],
  },
  {
    title: 'Always-on agent',
    footer: 'Only the agent has these, in its own chat and its background runs. You find it in the sidebar.',
    tools: [
      { names: ['agent_request'], title: 'Request approval from WhatsApp', detail: 'Propose an outside action for your private approval' },
      { names: ['agent_message'], title: 'Message you', detail: 'Tell you something from a background run' },
      { names: ['agent_follow_up', 'agent_follow_up_cancel'], title: 'Follow up', detail: 'Wake itself at a set time to look at something again' },
      { names: ['agent_status'], title: 'Check its own state', detail: 'What waits for you, its follow-ups and recent runs' },
      { names: ['agent_instructions'], title: 'Change its instructions', detail: 'Propose new standing instructions, which you confirm' },
    ],
  },
  {
    title: 'Task board',
    footer:
      "Every chat in a project shares the project's task board; a chat outside one has its own. You find it in the desktop app's side panel. Ready tasks start in chats of their own, with Start or auto-start.",
    tools: [
      { names: ['board_view'], title: 'Read the board', detail: 'See the tasks and who works on them' },
      { names: ['board_add', 'board_update'], title: 'Add & move tasks', detail: 'Line up work, edit tasks and move them between columns' },
      { names: ['board_delete'], title: 'Delete tasks', detail: 'Remove tasks from the board' },
      { names: ['board_start'], title: 'Delegate tasks', detail: 'Start a task in a new chat that works on it' },
    ],
  },
  {
    title: 'Files',
    footer: "Models only see files in Clanker's private workspace.",
    tools: [
      { names: ['list_files'], title: 'List files', detail: 'Browse the workspace and find files by name' },
      { names: ['read_file'], title: 'Read files', detail: 'Text, images, PDFs and Office documents' },
      { names: ['search_files'], title: 'Search files', detail: 'Look for text inside files' },
      { names: ['write_file'], title: 'Create files', detail: 'Write new files or replace existing ones' },
      { names: ['edit_file'], title: 'Edit files', detail: 'Change parts of an existing file' },
      { names: ['move_path'], title: 'Move & rename', detail: 'Reorganise files and folders' },
      { names: ['delete_path'], title: 'Delete files', detail: 'Remove files and folders' },
      { names: ['present_files'], title: 'Present files', detail: 'Hand finished files to you and your Library' },
    ],
  },
  {
    title: 'Code',
    footer: 'Scripts run on this phone. The runtimes download on first use.',
    tools: [
      { names: ['run_python'], title: 'Python', detail: 'Data, charts, Office documents and PDFs' },
      { names: ['run_javascript'], title: 'JavaScript', detail: 'Scripts with npm packages' },
      { names: ['run_shell'], title: 'Shell', detail: 'Android shell utilities' },
      { names: ['check_page'], title: 'Check pages', detail: 'Run pages, apps and games it built, try them and see them' },
      {
        names: ['job_output', 'job_kill'],
        title: 'Background jobs',
        detail: 'Run long scripts while the model keeps working',
      },
    ],
  },
  {
    title: 'Location',
    footer:
      'Used when a request depends on where you are. Your device asks for permission the first time, and only gives the location while Clanker is open. It is sent to the model and stays in the chat. Paired devices with full access can ask this one too.',
    tools: [{ names: ['get_location'], title: 'Your location', detail: 'Find places near you, local weather and directions' }],
  },
  {
    title: 'Phone',
    footer:
      "Needs Clanker phone control turned on in Android's accessibility settings. What is on screen is sent to the model; a Stop button stays up while it works.",
    tools: [
      {
        names: [
          'phone_screen',
          'phone_tap',
          'phone_type',
          'phone_scroll',
          'phone_swipe',
          'phone_press',
          'phone_open_app',
          'phone_list_apps',
        ],
        title: 'Phone control',
        detail: 'Open apps, read the screen, tap, type and scroll',
      },
    ],
  },
  {
    title: 'Computer',
    footer:
      'Desktop app on Windows and macOS. The model sees the screen, clicks, types and opens apps while a Stop button and Esc Esc stay ready and you watch an overlay. Consequential clicks ask you first in Ask mode; a password or one-time code is typed only from text you gave in that chat, and isn’t shown in step titles or captions; payment details are never typed. Turn it on in Settings → Computer.',
    tools: [
      {
        names: [
          'computer_observe',
          'computer_batch',
          'computer_click',
          'computer_type',
          'computer_key',
          'computer_scroll',
          'computer_drag',
          'computer_window',
          'computer_annotate',
          'computer_wait',
          'computer_stop',
        ],
        title: 'Computer use',
        detail: 'See the screen, click, type, scroll, switch and open apps',
      },
    ],
  },
  {
    title: 'Browser',
    footer:
      'Desktop app only, with web access on. The model browses in a tab of the side panel, where you can watch and step in. It uses your sign-ins there. In Accept edits mode, clicks that look consequential (Buy, Send, Delete…) ask you first; it fills passwords and one-time codes only from text you gave in that chat (it isn’t shown in step titles or captions), and never types card numbers.',
    tools: [
      {
        names: ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_key', 'browser_scroll', 'browser_wait', 'browser_close'],
        title: 'Browser use',
        detail: 'Open pages in the side panel, read, click and type',
      },
    ],
  },
  {
    title: 'Long chats',
    footer: 'Lets the model summarise older parts of a long chat to stay within its context budget. Past the auto-compression threshold, the app compresses history on its own either way. To summarise the whole chat yourself, send /compact.',
    tools: [
      { names: ['compress'], title: 'Compress history', detail: 'Summarise older messages to free up context' },
      { names: ['decompress'], title: 'Restore history', detail: 'Bring back messages it compressed' },
      { names: ['search_context'], title: 'Search history', detail: 'Find details in compressed messages' },
      { names: ['retrieve_output'], title: 'Retrieve outputs', detail: 'Get back a long tool output set aside to save context' },
      { names: ['context_status'], title: 'Context status', detail: 'Check how much of the budget is used' },
    ],
  },
];

export const WEB_TOOLS: ToolEntry[] = [
  { names: ['web_search'], title: 'Web search', detail: 'Look things up with the search provider' },
  { names: ['web_fetch'], title: 'Read pages', detail: 'Open web pages and download files' },
];

/** On only in chats with memory on; listed on the memory screen rather than with the local tools. */
export const MEMORY_TOOLS: ToolEntry[] = [
  {
    names: ['memory_save', 'memory_update', 'memory_forget'],
    title: 'Let models save memories',
    detail: 'Models remember, correct and forget things as you chat',
  },
  { names: ['memory_search'], title: 'Look up memories', detail: 'Models can search all your memories, not just those they were given' },
  { names: ['search_chats', 'read_chat'], title: 'Search past chats', detail: 'Models can look up and read your earlier chats' },
];

export const entryOn = (entry: ToolEntry, disabled: string[]) => !entry.names.some((n) => disabled.includes(n));
