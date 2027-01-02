# Clanker 1.3.0-beta.60

## Voice chat
- **Talk to Clanker on desktop and Android.** Hold or right-click the microphone and choose Start voice chat. Mute or hang up in the composer. A tap still starts dictation. On Android, install the new build to make calls.
- **You control what Clanker can access.** Voice chat streams audio to your chosen provider without sharing your screen. Clanker asks for confirmation before reading private data or taking action. Dictation audio stays on your device.
- **Choose a speech-to-speech model in Settings → Voice.** Voice chat and desktop computer use now support MiniCPM-o 5.5 through ModelBest or vLLM-Omni duplex, alongside OpenAI Realtime and Gemini Live.

---

# Clanker 1.3.0-beta.59

## Always-on agent
- **The agent revisits your questions.** During private check-ins, it can look for a new fix, double-check earlier advice or catch an approaching deadline in an older notice. If a verified change affects your options, it can tell you what changed, cite the source and suggest a next step, even when it isn't urgent.
- **You can check sooner.** Automatic check-ins research one topic at most once every six hours. Start a manual check-in to try the next topic without waiting. When chat history and Clanker monitoring are enabled, the agent can use recent chat titles to pick a topic. Those suggestions stay out of WhatsApp conversations.

---

# Clanker 1.3.0-beta.58

## Navigation
- **The tab bar stays on every page on mobile.** Projects, their chats, Settings and every other page keep it at the bottom. The open section stays highlighted, and tapping its tab goes back to that section's start.
- **Phone forms and composers keep clear of the tab bar.** Keyboards, footers and file viewers now account for the bar, so fields and buttons are not hidden underneath it.

## WhatsApp
- **The agent sounds like an assistant.** It still answers people in their language, but no longer copies their slang, swearing or pet names. Ask for another tone in the agent's standing instructions.
- **WhatsApp can be linked on an Android phone.** Clanker can link the phone itself with a phone number and pairing code, keep its messages and sending rules on that device, and send files up to 20 MiB there. Each phone or computer keeps its own link.
- **Removing WhatsApp only affects that device.** Unlinking deletes the messages stored on the phone or computer where you remove it, and adding or removing the plugin no longer unlinks your other devices.
- **The agent uses your chosen name in WhatsApp.** The name in Agent settings is used to recognise messages addressed to it and in the WhatsApp settings, rather than always assuming “Clanker”.

## Memory
- **The agent can use your memories on WhatsApp.** When it answers people there, it now knows the memories that aren't sensitive. Sensitive ones never reach those replies, and nothing people write there is saved as a memory.
- **Sensitive memories are told apart for you.** A model decides when a memory is saved, and sorts the ones you already have after your next reply or from Settings → Memory. Until then they count as sensitive. Switch any of them with its lock, and filter the list by Sensitive or Shared.
- **Sensitive memories stay private across devices.** When two devices hold different choices for the same memory, the sensitive choice wins when they sync.

## Always-on agent
- **Check-ins act without asking for approval.** Routine check-ins and other self-started runs can use their permitted tools immediately. Messages other people send over WhatsApp still wait for you, and follow-ups from a run that needed approval keep that requirement.
- **A failed run doesn't repeat finished work.** If a run fails or is paused after taking an action, Clanker reports the stopped run instead of starting it over and potentially doing the same action twice.

## Chat
- **Follow-up prompts have their own controls.** Starter prompts and the next-message suggestion after a reply now have separate switches and model choices, and those choices sync to paired devices.

## Builds and releases
- **Linux gets a native desktop package.** `npm run build:all` and release CI now build and upload a `.deb` for Linux, alongside the Android, Windows and macOS packages.

# Clanker 1.3.0-beta.57

## Location
- **Clanker can use your location.** Ask for places nearby, local weather or directions without typing where you are. Your phone asks for permission the first time, and the location is only read while Clanker is open. Turn it off in Settings → Tools.
- **It follows the device you write from.** In a chat that runs on your computer, a message from your paired phone uses the phone's location. This needs full access between the two and the new version on both.

## Dictation
- **Android dictation is quicker.** Clanker preloads the speech model as you begin speaking and uses the phone's fastest available on-device speech engine, reducing the wait before your words are transcribed.

# Clanker 1.3.0-beta.56

## Paired devices
- **Manage files and retry workflows on the host.** Create folders, rename or delete remote files and folders, and retry a stopped or failed workflow from its snapshot on the host.
- **Browse and edit paired workspace files.** Browse a paired workspace in Files, use its file and folder names in `@` mentions, and save text edits back to the host. If the file changed there, reopen it rather than overwriting the newer version.
- **Control host workflows from a paired device.** Review workflows, answer questions, inspect recent runs and stop them from a full-access paired device. The host keeps running them if you disconnect.
- **Run project tasks and branch chats on the owning computer.** Start a project board task on the computer that owns the folder, or branch a paired chat there so the branch uses the right files.

## WhatsApp
- **Send photos, MP4 videos and documents.** Ask Clanker to send a workspace file or chat upload with an optional caption, up to 50 MiB per file. Ask for a document to keep the original bytes.

# Clanker 1.3.0-beta.55

## Workflows
- **Start a workflow from a paired device.** The computer that owns the project runs it, even after you close the app on your phone. Refresh the status from your phone; reviews and questions stay on the host.

## WhatsApp replies
- **Your own WhatsApp requests skip approval.** Clanker handles your original words privately. Other people’s requests and mixed batches still need your approval. Approval cards get priority when syncing to a connected phone, even when a reply arrives alongside them.
- **Approval alerts survive a busy reply.** A new approval still notifies you when a reply arrives at the same time, and a synced reply does not announce it twice.

## Chat
- **Chat lists show what needs you.** The sidebar and project chat lists now share working, unread and waiting indicators, with screen-reader labels for questions and approvals.
- **Follow-up prompts can start the next message.** With suggested prompts on, Clanker offers one short next message after a reply. Press Send on the grey prompt to insert it into the composer, edit it and send when ready.

## Dictation
- **Android dictation keeps microphone access.** Clanker now preserves the microphone permission through Expo's image-picker configuration and points to Android Settings when access is denied.

# Clanker 1.3.0-beta.54

## WhatsApp replies
- **You approve outside actions privately.** Requests for Todoist tasks, messages to another chat and Windows package installs show a one-time approval card in Clanker. Other requests and uncertain recipients go to private review first. WhatsApp participants never receive the private tool output or your reason for declining.
- **Clanker can look things up.** With web access on, it can search public information and open the results. It can also search earlier messages in the same chat, without access to other conversations, private files or mail.
- **Group pings use real WhatsApp mentions.** Clanker can tag recent speakers or carry through a mention from a message instead of typing a long number.
- **Better follow-ups.** The agent sees where its last reply ended, checks for repeated answers and is encouraged to stand up for the account owner rather than join a pile-on.

## Orchestrators
- **The planner can do the hard parts.** It can implement critical pieces directly, delegate routine work and take over after repeated failed checks. Normal tool permissions and Plan approval still apply. Reviews happen at requested milestones, blockers and completion rather than every 30 rounds.
- **Each model gets its own working history.** With output retrieval enabled, each sees its own calls in full and compact references to the other's work. Decisions and handoffs stay visible to both. The full activity log remains in the chat.

# Clanker 1.3.0-beta.53

## Orchestrators
- **The planner uses far less.** Reviewing every 8 rounds of the executor, over the whole history, could cost several times what the planner model would have used doing the job alone. It now checks in every 30 rounds. Finished work, blockers and repeated test failures still come back to it straight away.
- **It reads the executor's work in brief.** Long files the executor wrote and long outputs it got are shortened for the planner, which can still open any of them whole. The executor sees everything, as before.
- **Claude planners read their earlier history from the cache again.** After a long stretch by the executor, Claude no longer found what it had cached and took in the whole chat as new. The cache now also lasts an hour for planners rather than 5 minutes.
- **Check-ins are short.** When work is on track the planner says so in a sentence or two, and the plan stays as it was instead of being written out again.

## Mentions
- **"@" finds chats in every project.** Chats in a project with project-only memory were missing from the list, and typing their name did nothing. They now show with their project's name, and mentioning one lets that chat read it. Models still can't find or open such chats by themselves.

## Models
- **Claude can write as much as each model allows.** Clanker capped every Claude response at 32,000 tokens, or 8,192 without an effort level, and thinking counts toward that. It now uses the model's own limit: 128,000 for Opus 5.6 and other current models, less for older ones. A “Max output tokens” you set yourself still applies, and when it's empty the field shows the limit in use.
- **A response cut off while thinking carries on by itself.** A model that spent its whole output limit on thinking used to end the reply with nothing written. It's now asked again with its thoughts so far and told to start on the work. After two more tries in a row the reply stops as before, the second of them at the model's lowest effort. This works with every provider, and in side chats, subagents and Megaswarm too.

# Clanker 1.3.0-beta.52

## Always-on agent
- **Talk to Clanker in any WhatsApp chat.** Say “Hi Clanker” in a chat or group, or reply to one of its messages, and it answers there. That works for you and for everyone else in the chat. After it answers you can go on without its name for about 5 minutes, or until the chat moves on to something else. It stays quiet when a message isn't meant for it.
- **It answers at any hour**, since active hours are for what it does unasked, and it waits only a couple of seconds for you to finish typing. In a chat it still sees only that chat, and none of your mail, files, notes or memories. If you wrote there in the last 5 minutes, you get no notification for its answer.
- **It has its own switch.** “Talk to Clanker in chats” is under Plugins → WhatsApp → Settings, on by default and separate from “Answer WhatsApp for me”. It needs “Allow changes”, and pausing the agent stops it too.

## Skills
- **Skills you installed for other agents work here too.** On desktop, Clanker finds the ones in the folders Claude Code, Codex, DeepSeek Harness and others read (`~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.dsh/skills`) and offers them to models and in the "@" list. Install or remove one and the next reply knows, with nothing to import.
- **Projects bring their own.** Chats in a folder project also get the skills in that folder, such as `.agents/skills` or `.claude/skills`, and in the folders above it in its repository.
- **You choose which are used.** The Skills page lists them by folder, each with a switch, and one switch turns them all off. Those from Gemini CLI, Copilot, Cursor and OpenCode start off. A skill of your own with the same name is used instead, and Clanker never changes the files.

## Details tab
- **Each subagent has its own numbers.** The side panel's Details tab lists every subagent with its model, tokens and time. Open one for its tokens sent, cached and written, speed, context size, waiting and tool time, and which tools it used.
- **Orchestrators are split by model.** The planner and the executor each show their own tokens, cache hits, speed, context, time and tools, and "Context over time" can chart either one alone. A chat moved between Orchestrators has a section for each, and a role given another model along the way shows each model apart.
- **Model switches show on the chart.** "Context over time" marks where the chat was moved to another model or Orchestrator, and the compression limit is drawn only for the model it's on now.
- **Continuing a cut-off reply on another model no longer moves its earlier usage.** What the first model had used was counted under the new one, here and on the Usage page. Replies already continued that way stay as they are.
- **Subagents now record how long their first token took.** For older ones, only the time the model spent writing is known.

## Settings
- **Custom instructions save as you type.** Leaving the page without pressing Save used to throw away what you wrote. There's no Save button any more, and a project's instructions work the same way.
- **Instructions changed on another device show up while the page is open.** The page used to keep the old text, and saving it would undo the other device's change.

# Clanker 1.3.0-beta.51

## Notifications
- **Clicking a notification always opens its chat.** On desktop and phone, it did nothing if that chat was the last one open but you were on another page, such as Settings or the Agent page. It now goes back to the chat from wherever you are, closing the sidebar, or a phone’s side panel, if it was in the way. The always-on agent’s notifications do the same.
- **Chats still syncing open when they arrive.** Tapping a notification for a chat your phone didn’t have yet did nothing. It now waits up to 15 seconds for it, and tells you if it can’t be found.
- **Home remembers your chat.** After opening the agent’s chat from a notification, Home takes you back to the chat you had open.

## Always-on agent
- **It sees the photos people send you on WhatsApp.** Answering for you, it used to get only the word “Photo” and say the picture came through blank. It now looks at photos, stickers, the cover of a video and link previews before it replies. View-once photos stay unseen. Pictures that arrived before this update can't be looked at.
- **It opens links people send.** For a TikTok, Instagram or YouTube link it gets the title, description and cover picture; for other pages, the text. It can only open links that were sent in that chat, exactly as written, and never an address on your computer or home network. The site sees a visit from your internet address, and turning off web access in Settings stops it.
- **Replying to you with a photo in a group counts.** Only text replies and mentions used to reach the agent.
- **Both work in your own chats too.** Ask Clanker about a photo or link in any WhatsApp chat.

## Models
- **Mistral models have their icon.** The orange pixel M now shows beside them in the model picker and wherever else a model's icon appears. It covers Mistral, Mixtral, Ministral, Magistral, Devstral, Codestral, Pixtral, Voxtral and NemoChonk, plus Mistral's own API as a provider.

# Clanker 1.3.0-beta.50

## Navigation
- **Switching tabs on a phone is quicker.** Each switch used to redraw the whole sidebar, every chat in it included, and build the next page from nothing. The sidebar is now left alone, and the other tabs' pages are made ready while the app is idle.
- **Tabs move when you switch.** The highlight glides to the tab you tapped straight away, its icon brightens, and the page fades in from that side. With reduced motion on, they change without moving.

## Tools
- **Commands no longer hang after they've finished.** If a command left a program running, such as a server or `adb`, the agent could wait on it for as long as that program ran, even past the command's time limit. It now carries on within about three seconds, is told the program is still running, and the program stays open.
- **Slow commands move to the background.** After 2 minutes the agent stops waiting and gets on with other work while the command carries on. Commands may now run for 10 minutes unless the agent sets another limit, instead of 1.
- **The agent hears when a background job ends.** If it had finished its turn, it's woken with the result and carries on. A job that's still running is mentioned after 5, 10 and 20 minutes, then every 30, with its latest output. One that has printed nothing for 5 minutes is pointed out too, as it may be stuck.
- **Stop a background job from the chat.** Commands left running show under the reply, each with a Stop button.
- **The agent can see a running command's output.** Checking on a job used to say only that there was no result yet. This works on desktop.

## Workflows
- **Adding a block no longer crashes the app on some Android phones.** The wires between blocks were drawn as one picture of the whole workflow, which could get too big for the phone as blocks spread out, such as on a Galaxy Z Fold. Only the part on screen is drawn now, however large the workflow is.
- **Moving blocks and pulling wires is smoother.** Every movement of your finger or mouse used to redraw the whole editor, with all of its blocks and wires. Now only what you're moving is redrawn. Other wires find their way around a block once you drop it.

# Clanker 1.3.0-beta.49

## Navigation
- **The sidebar is shorter.** Schedules, Workflows, Library, Skills, Plugins and Usage now live under More, which opens a page with all of them. If a workflow needs you while it's tucked away there, More shows the count.
- **Pin what you use to the side bar.** On desktop, right-click anything on the More page to pin it, and right-click its row in the sidebar to unpin it.
- **Phones have a tab bar.** It starts with Home (your chat), Agent, Projects and More. The sidebar now opens from every tab, not just the chat.
- **Arrange the tab bar by dragging.** Hold a tile on the More page until it lifts, then drag it onto the bar to pin it, or around the page to reorder it. Drag a tab along the bar to move it, or from the More page's bar up into the page to unpin it. Hold and let go without dragging for a menu: Pin to tab bar, Pin to side bar or Pin to both. The bar holds up to six tabs, and Home and More always stay on it. Each device keeps its own layout.
- **Buttons at the top right have room on desktop.** The plus on Schedules and Projects, and the buttons in the same place on other pages, sat right against the window's edge.

## Chat
- **A new chat is ready to type in.** The cursor goes in the message box however you start one: from the sidebar, a chat's menu or a project. On a phone the keyboard comes up too.
- **The message box's buttons are evenly spaced on desktop.** The model's name, computer use, the microphone and Send or Stop each had a different gap between them. They now sit the same distance apart.
- **Plugins has a plug as its icon.** The sidebar, the tab bar, the message box's menus and plugin tool calls showed a generic grid of squares.
- **Workflows and Library have clearer icons.** Workflows is a branching chart and Library a stack of pictures, matching their coloured icons on the More page. They were a pulse line and a pile of sheets.

## Tools
- **Python scripts find their files in large projects.** A project over the 60 MiB a script can be given used to be copied in listing order, so a small source file could be left out while big images got in. Files the script names now go first, then small source files, then everything else from smallest to largest. JavaScript runs use the same order.
- **`run_python` takes `input_files`.** As in `run_javascript`, the model can list just the files a script needs, or none. If a listed file is over 25 MiB, or the list is over 60 MiB, both tools now say so instead of running without it.
- **A script that opens a file that was left out says why.** The error names the file, gives the reason and suggests what to use instead.

# Clanker 1.3.0-beta.48

## Always-on agent
- **The Agent has Clanker's face as its icon.** The sidebar, the Agent screen and the Agent row in Settings showed a generic broadcast or wrench icon. They now show the head from the app icon, in the same colour as the icons around it.
- **Setting up the Agent opens as a popup on desktop.** The form was stretched across the whole window. It now has the same frame as the schedule and project forms.
- **A new Agent is called Clanker.** You can still give it another name, and one you already set up keeps its own.
- **Answer WhatsApp for me is now a WhatsApp permission, and on for a new Agent.** Find it under Plugins, in WhatsApp's settings, on any of your devices. The Agent's setup form and the page that links WhatsApp both say when it will answer for you. An Agent you already set up keeps its setting.
- **The Agent's chat is easier to read.** Each update starts with one line saying what prompted it and when, such as “WhatsApp · Family”. Tap it for the messages or the Agent's own note, which used to be written out in full above every update. The status at the top is smaller, and messages no longer show through around it.
- **The Agent's page has a back button on desktop.** It takes you back to the chat you came from.
- **You're notified whenever the Agent sends something, on every device.** That covers its messages to you, things it needs you for, and now also its WhatsApp replies. It shows while you're using Clanker too, unless you have that chat open. If a device was away and missed more than three, it gets one summary.
- **Hear from the Agent with your phone in your pocket.** An Android phone only gets these while Clanker is closed if it stays reachable, so that switch is now on the Agent screen as well. The phone also asks for permission to notify once there's an Agent.

# Clanker 1.3.0-beta.47

## Chat
- **The context meter no longer drops when you switch models.** A model that hadn't answered in the chat yet was shown at a rough guess, often far too low. Clanker now learns how each model's token counts compare with its guess and uses that in every chat. For a model it hasn't seen answer yet, it goes by the previous model's count. Automatic compression uses the same numbers.
- **Switching to a model with less room keeps more of the chat.** If the chat is past the new model's compression limit, the previous model summarises it when you send your next message, and the new one carries on from that summary. "Compacting" shows above the message box meanwhile. If the previous model can't do it, the app compresses the chat itself, as before.
- **The model gets told what to compress.** When a chat has grown a lot since it was last compressed, the model now sees its largest older stretches by name, so it can summarise them itself before the app has to.
- **Long tool outputs are set aside before anything is summarised.** When a chat passes the compression limit, long old outputs are swapped for a short placeholder first, and the model can get any of them back in full with the new `retrieve_output` tool. Older messages are only condensed if that doesn't free enough. Your view of the chat stays the same.
- **`read_file` returns more of what was asked for.** A read that gives a number of lines can now be up to twice as long, depending on the model's context budget. If it still has to stop early, it says that it reached the size limit.

## Side panel
- **A Details tab shows how a chat uses its context and time.** It charts the size of every request and how much of it was cached, marks where the chat was compressed, and splits the time between waiting for the model, the model writing, tools, and waiting for you. Below that are token totals, the slowest tools, each model's share and a list of compressions. Open it from the side panel's new tab, on desktop and on the phone.
- **Replies now record how long the first token took.** Older replies don't have it, so the Details tab says when that part of the time is missing.

# Clanker 1.3.0-beta.46

## Chat
- **You can see when a chat is compressed.** A line under the reply says when earlier messages were compressed, by the app or by the model, and about how many tokens that freed. Tap it to read the summary the model now works from. While the model is writing such a summary, "Compressing" shows above the message box.
- **The context popup counts it.** "Times compressed" shows how often the chat's history was compressed so far, /compact included.

# Clanker 1.3.0-beta.45

## Chat
- **Sending a message takes you to the bottom.** If you had scrolled up, the chat stayed where it was. Now it scrolls down to your message and follows the reply, also when you send an edited message.
- **Desktop keeps following after you send.** Sending from the bottom of a longer chat could leave your message and its reply out of view below.
- **The jump-to-bottom button goes to the bottom on desktop.** It could scroll to the top instead.

## WhatsApp
- **The always-on agent answers messages much sooner.** It waited 45 seconds after the last message and looked only every 15. Now it looks every 3 seconds and waits for 8 seconds of quiet, up to 45 if messages keep coming. Where you wrote yourself in the last five minutes it still waits a minute, so it doesn't talk over you, and a chat that waits no longer holds up the others.
- **Your own chat is labelled as yours.** The chat with yourself showed as a bare number, so an agent could offer it as someone else's.
- **Mentions of you in groups are noticed after a restart.** They were missed until you had written something yourself, so the always-on agent didn't answer them.

## Desktop sidebar
- **It stays open while a tab is pinned.** Starting a new chat or switching to another folded the sidebar away, pinned tabs included, unless you had opened it in that chat before. Now an open sidebar stays open until you hide it.
- **Shortcuts for new tabs.** Ctrl+T opens an empty tab in the right sidebar and Ctrl+B a new browser (Cmd on macOS).
- **Ctrl+` always starts a new terminal.** It used to switch to one already open.
- **On Windows, the sidebar's shortcuts also work while you're in a page in its browser.** The page used to swallow them.
- **A new browser tab is ready for an address.** The blank page could take the keyboard from the address bar.

# Clanker 1.3.0-beta.44

## WhatsApp
- **Clanker can use your WhatsApp.** Add WhatsApp under Plugins on your computer and scan the code with your phone. Agents can then find, read and search your chats, by the name you saved someone under, the name they use themselves or their number, and send a message when you ask. Everything Clanker sends starts with “Clanker:”; the desktop app adds it, so a model can't leave it out.
- **The always-on agent can stand between you and your messages.** Turn on **Answer WhatsApp for me** in its settings. When someone writes and you haven't answered within a minute or so, it replies, tells you in its chat, or both, depending on what it's about. It doesn't agree to things for you. In groups it only answers messages that mention you or reply to you.
- **What others write can't reach your things.** While answering, the agent sees that one chat and none of your mail, files, notes or memories. It can only answer the chat that wrote, once for each message, and not one older than 12 hours.
- WhatsApp has no official way to link a personal number, so this is against its terms and it may suspend or ban the number. Messages are kept unencrypted on the computer until you remove the plugin. Photos, voice messages and files show only as placeholders.

## Always-on agent
- **It reads your apps without asking, as it was meant to.** Since beta 42 it asked for permission each time it wanted to look at Gmail, Calendar or another built-in plugin, so its check-ins came to nothing.
- **No daily limit unless you set one.** It used to stop after 12 background runs a day. Agents still on 12 now have no limit; other limits stay.

## Memory
- **Send all memories to every chat.** A switch in Settings → Memory brings back how memory worked before beta 43, for when looking memories up misses things. It shows about how many tokens that adds to each chat. It's off unless you turn it on, and the higher limit stays either way.

# Clanker 1.3.0-beta.43

## Memory
- **Room for about eight times as much.** Every memory used to go into every chat, so they had to fit in 12,000 characters, and once full, new ones were dropped without a word. Now 100,000 characters fit. Preferences and standing rules still go to every chat; the rest are looked up when they fit what you ask. If you have only a few memories, every chat still gets them all.
- **Search by meaning.** In Settings → Memory you can pick an embedding model from an OpenAI-compatible, Ollama or Gemini provider, such as one on your own llama-swap server. Asking about your graphics card then also finds the memory about your Radeon. Without one, or while its server can't be reached, memories are found by the words they share with your message. Each device makes its own index; only the memories themselves sync.
- **Models can look things up.** A new `memory_search` tool lets a model search all your memories, in side chats and subagents too. When it saves one much like another, it's shown the older one so it can merge them.
- **You choose what every chat gets.** Clanker tells preferences from facts by their wording. Open a memory and flip **In every chat** to decide yourself. The list marks those memories and has a search box.
- **A full memory says so,** under the reply that couldn't save something and in Settings.
- **Secrets stay out.** Models are told never to save passwords, codes or API keys, even when asked, and forgetting a memory no longer repeats its text in the chat.
- Update all your devices together: an older version still puts every synced memory into each chat, and can't save more once they pass 12,000 characters.

# Clanker 1.3.0-beta.42

## Always-on agent
- **An agent that stays on.** **Agent** in the sidebar is one lasting chat with an agent that also works between your messages. Every few hours it looks at your connected apps, its own follow-ups, and what failed or is ready for review in Clanker, and writes to you only when something new needs you. You choose how often, between which hours, and on which device and model. A morning brief is there if you want one.
- **It asks before it acts.** On its own it only reads, and drafts in its own folder. Sending, changing something in an app, running a command or deleting is saved for you as a card, in its chat and on your other devices. Allowing it runs exactly what the card shows, once.
- **See what it did.** Its page lists what waits for you, its follow-ups, and each background run with what came of it and the tokens it used. **Check now** has it look at once, and **Pause** stops it until you resume. It runs at most 12 times a day unless you change that.
- **It remembers.** It keeps notes between runs, and you can tell it in its chat what to watch or leave out. It shows you any change to its standing instructions first.
- It works while Clanker is open on the device it lives on, and not while that device sleeps.

## Performance
- **Agents' scripts use far less memory on desktop.** Each script run copied the workspace's files, up to 60 MB, through the app's window as text several times over. A few runs in a 40 MB workspace could take the window past 2 GB; the same runs now stay under 1 GB, take about half as long and no longer hold up the window.
- **Fewer freezes on desktop while agents work.** Saving chats, listing a project's files and starting commands made the window wait, for over half a second at worst. They now run in the background, and what subagents have done so far is no longer copied again at every update.
- **Terminals stay responsive while agents work.** Each terminal and each running command now has its own connection, so a few of them at once no longer hold up typing or opening another terminal. Heavy output is paced to what the terminal can draw, and resizing the panel no longer redraws the terminal at every step.
- **Dictation frees its memory.** The on-device speech model, about 400 MB, stayed loaded until the app closed. It's now unloaded after five minutes without use.
- **Computer use is much faster.** Actions no longer hang for up to 8 seconds while Clanker looks for a paired device that's away. On Windows, apps open without starting PowerShell first, and reading a window's controls takes about half as long in many apps.
- **Several computer actions in one go.** When the agent knows its next steps, such as filling in a form or drawing, it can send them together instead of stopping to think after each. The batch stops if another window comes to the front or a button is gone, and passwords and risky clicks are still checked at every step.
- **Shorter screen listings.** After an action, the agent gets only what changed on screen when little did, and on Windows a button's own label is no longer listed twice.

## Chat
- **Paste images and videos directly into Android chats.** Long-press the message box and choose Paste, or tap an image suggestion on a compatible keyboard. The media appears as an attachment without replacing your draft. This replaces the separate paste button in the + menu.
- **Send while a file or image is still uploading.** Your message shows at once with its attachment marked “Uploading…”, and nothing goes to the model until the upload finishes. It works for queued messages, edits and side chats too. If an upload fails, the message isn't sent and the reply says why. You can also cancel an upload with the × on it.
- **`/plan` and `/model` commands.** `/plan` followed by a task switches the chat to plan mode and sends it. `/plan` alone just switches the mode, and `/plan off` leaves it. `/model` opens the model selector.
- **Pick a model with the keyboard.** On desktop, the up and down arrows move through the model selector and Enter picks one, in the message box's menu and in the Models window. Clicking still works.
- **Favorite models.** Tap the star beside a model or Orchestrator in the Models window and it's listed under **Favorites** at the top, there and in the message box's model menu. Favorites have an order of their own and follow you to your paired devices. Two favorites with the same name say which provider each one came from.
- **The model selector shows usage for chats that run on another device.** On your phone, a chat that runs on your PC now lists the PC's subscriptions with their plan and what's left, and a button to refresh them. The desktop's Models window does the same. Only the plan and the remaining usage are sent, never the account or its sign-in. Update both devices to see it.

## Files
- **Edit text files in the phone's side panel.** Tapping a text, code or Markdown file under **Files** in the right panel now opens it there, where you can change and save it. Markdown shows rendered first, with a pencil to edit it. Long-press a file to open it in another app instead, or to edit a web page.
- **An Edit button for Markdown and web pages on desktop.** It replaces the `</>` icon. **Preview** goes back, and shows Markdown with your unsaved changes. Long lines in text and Markdown files now wrap.

## Builds and releases
- **A `+build.N` tag builds newer work under a version already out.** Pushing `v1.3.0-beta.41+build.1` puts the result on a release of its own instead of being refused for not matching app.json, and its notes lead with what's under Unreleased above that version's own. What follows the `+` doesn't count when the app compares versions, so a real bump still outranks it.

## Fixes
- **Close Clanker while another computer works on your prompt.** In a project whose folder is on another computer, the agent works on that computer and carries on when you close Clanker on the device you asked from. Reopening it used to show the reply as interrupted until you opened the chat. Now the reply picks up live by itself, also after a lost connection. A new chat no longer goes missing if you close Clanker right after sending, and a message that did arrive no longer comes back as unsent. New chats there also start in the permission mode you picked, instead of always Accept edits.
- **Files in replies work for chats that run on another device.** When a chat ran on a computer, its images were blank boxes on the phone, and its file cards and web pages didn't show at all. The phone now gets images and web pages from the computer when they're shown, a page along with the scripts, styles and images it loads, and other files when you open them. It keeps copies for while the computer is away. Both devices need this version.
- **Even spacing in the phone's message box.** The context bar, effort gauge, microphone and Send button now sit the same distance apart.
- **The model selector is centered on phones.** The space between it and the buttons on its left and right is now equal.
- **Saving a file on desktop keeps its Windows line endings.** An edit in the file tab used to change every line ending in the file.
- **Cleaning up the chat list keeps your changes.** When the app trimmed a chat's oversized file list at launch, a rename, archive, pin or model change made while that chat wasn't open could be undone, and a chat whose file couldn't be read at that moment dropped out of the list. Now only the file list is redone.
- **More oversized chats are cleaned up.** Any chat with over 100 files listed for one reply is now trimmed, not only the very largest, and none is read again at every launch.
- **Clanker's temp folder no longer fills the disk.** What agents' commands left there, such as test browser profiles and build output, was never deleted and could reach tens of GB. The desktop app now deletes anything untouched for a day, shortly after it starts and every six hours. Anything still in use is left alone.
- **The “Thinking…” dot stays still when your system asks for reduced motion.**

---

# Clanker 1.3.0-beta.41

## Performance
- **A working reply uses far less CPU, GPU and memory on desktop.** The pulsing “Thinking…” dot took a third of a processor core and about 260 MB while it showed, and spinners were drawn at the display’s full refresh rate, up to 240 times a second. Both now cost a fraction of that.
- **Much less written to disk.** A command that created thousands of files, such as a build in a project’s folder, had every one listed in the Library’s index, which is rewritten as chats change. A reply now lists at most 100, and oversized entries are cleaned up the next time the app starts.

## Chat
- **Your answers show as messages.** Answering a question from the agent now puts a bubble on the right, like a message you sent, with the question above your answer. It stays in view when the reply's steps are folded. Skipped questions stay with the steps.
- **Questions show once.** A question from the agent no longer repeats its choices above the message box. Answer it on its card in the reply, or type your answer in the message box.
- **What you've typed stays put.** Switching chats or screens, or restarting the app, no longer empties the message box: each chat keeps its own unsent text, quotes, attachments and message edit on that device. What you put into widgets, quizzes, flashcards, the agent's questions and plan feedback is saved too, and follows its chat to your paired devices.
- **Retry carries on where a reply failed.** When a reply stopped on an error, such as losing the connection, **Retry** threw away everything it had done and started over. Now its thoughts, text and finished tool calls stay, and only the response that failed is asked for again, so tools that already ran don't run a second time. Side chats do the same.
- **`@` reaches every folder in a project's folder.** In a folder holding many files, only the first 2,000 were listed, so whole folders were missing from the list, even when typed out. Folders are now listed from the top level down, and going into one lists what's in it.
- **`@` no longer holds up typing on desktop.** Files are now listed and checked in the background.

## Plugins
- **Plugins work on the desktop app.** Adding one that signs in with its own account — Google, Microsoft, Dropbox, Spotify, or a service's own MCP server — now opens your default browser, and Clanker picks the sign-in up the moment you've allowed it instead of telling you to do it on your phone. Only the app you added it in waits for the browser, so its row offers **Cancel** while you're signing in, and a link that arrives late or from another app is ignored.
- **A Google client ID typed in works on Windows and Linux.** The app takes the return link for itself when a sign-in starts, so one-off setup there needs no rebuild. On a Mac, and on a phone, a Google client still needs a build made with it.

---

# Clanker 1.3.0-beta.40

## Agent tools
- **Agents can sign in for you.** They can fill in a password or one-time code in the browser, on your computer and on your phone, but only one you wrote in that chat, never a guess. Step titles, captions and page snapshots don't show it, the automatic skill review gets a marker instead, and it never lands in your saved memories. It stays in your own message and in the step's details if you open them. Card details, captchas, passkeys and sign-in approvals are still yours to do, and in live mode a password said aloud doesn't count.
- **Long Orchestrator tasks no longer stop early.** A reply ended after 16 handoffs between the planner and the executor, and routine progress reviews counted, so long work was cut off while going well. Now only 16 handoffs in a row with no work done in between end it.
- **Commands that worked aren't reported as failed.** On Windows, a command piped with `2>&1` came back with exit code 1 whenever the program wrote notices, even if it had succeeded.
- **Search several file patterns at once.** File searches and listings take a list separated by commas, such as `src/*.ts,*.md`.
- **Scripts run while a build is going.** A file deleted just as a Python or JavaScript script started, as builds do, made the whole script fail. It's now left out.

## Chat
- **Only the images meant for you.** Every image an agent opened while working, such as screenshots it took to check its work, used to show full size in its finished reply. Now they stay with its steps, under "Worked for…", and the reply shows only the images the agent puts in it.

## Performance
- **Chats open right away.** Picking a chat used to leave the last one on screen until the new one was read and laid out. Now its title and message box show at once, with placeholder messages until the real ones are in. If you pick another chat meanwhile, the first is never loaded. Project chats, and chats on their way from another device, do the same.
- **Long chats on desktop stay where they open.** A chat with long replies could keep jumping between its end and its first messages after opening, slowing down the whole window. It now opens on its latest messages and adds older ones as you scroll up. Find goes straight to a match, and a fast reply no longer scrolls out of view while you're following it.
- **Messages appear as soon as you send them.** The send button used to turn into a spinner while the app got the reply ready, and your message only showed after that. Now it goes straight into the chat, and copying attachments, looking up @mentions and preparing tools happen afterwards. Edits, Continue, `/compact` and side chat questions respond the same way.

---

# Clanker 1.3.0-beta.39

## Usage
- **The activity heatmap is a calendar now.** Days sit in week columns with a weekday per row, Monday first, with Mon/Wed/Fri and the month named beside the grid. The block fills its card at any width instead of floating at a fixed size. Tapping a day still shows its tokens.

# Clanker 1.3.0-beta.38

## Workflows
- **See what each agent did.** Open a step from a run's graph or its log to read the agent's whole transcript: its thoughts, tool calls, messages and any subagents, live while it works. Scripts and checks open too, with what they ran and printed. Runs from before this update have no transcript to show.
- **Agents can ask you questions, if you let them.** Turn on Questions in the workflow editor and an agent can stop its run to ask about something that matters, such as which branch to push to. You answer on the run's page, and other steps carry on meanwhile. It's off by default, scheduled runs never ask, and changing it asks for your approval again.
- **Told when a run needs you.** A question or a failed run sends a notification, or shows a card over the app when it's open, and the sidebar counts them until you've looked. They follow the notifications setting.
- **Workflows can start other workflows.** The new Workflow block runs another saved workflow, fills in its inputs, waits for it and passes on its result. Open the block to see that run. Stopping the first stops both, and a retry carries on inside the second. The review shows everything that would run, so one approval covers them all. Update every paired device before using it, since older versions can't read these workflows.
- **Agents can follow and stop runs.** Ask in chat how a workflow is going, what a step did, or to stop it. It works for runs you started yourself in the same project, and an agent can wait for a run to finish instead of checking again and again.
- **Inserted values work in Condition and Loop blocks.** The value button there added a bare name, which was compared as plain text. It now adds the reference itself.
- **The whole workflow, not a sketch.** Runs and workflows now show the editor's blocks with their prompts, scripts, checks and results, the branch a check took, and loops you can open. A big one opens on the step that is running or failed.

## Sync
- **Workflows in folder projects reach your other devices.** They used to stay on the computer with the folder, so a phone never showed them. They still run only on that computer, and each device still asks you to approve a workflow itself.
- **Usage adds up across devices.** Chats that don't sync (folder projects', temporary ones and ones with sync off) now send their token counts, though nothing that was said, so the Usage page includes them everywhere. Update every paired device to see it.
- **Workflow projects are all in view.** The project buttons on the Workflows page wrap onto more lines instead of running off the edge, and projects of the same name say which computer they're on.

## Models
- **A proper model list on desktop.** "All models and backends" opens as a dialog in the middle of the window instead of a phone sheet at the bottom. Where to run is listed down the side, providers show their usage in one line, and Enter picks the first search result.
- **Put models in your own order.** On desktop, drag a model or an Orchestrator pair up or down its list, or press Alt+Up or Alt+Down, and move a whole provider with the arrows beside its name. On phones, tap Reorder at the bottom of the model sheet. The order shows everywhere models are listed. A provider's model order syncs to your other devices, while the order of providers and pairs is each device's own. Models on a bridge keep the order it sends them in.
- **The quick model menu fits short windows.** Its last row, "All models and backends", no longer falls off the bottom of the window.

## Appearance
- **A cleaner collapsed message box on phones.** The permission mode no longer sits over the collapsed box; it appears when the box expands. A narrow desktop window keeps the box expanded, as a wide one does.
- **A tidier permission mode button.** It is now the same size as the model button across the toolbar.
- **Permission requests you can see.** A command waiting for your permission now shows as its own card under the reply, styled like questions and plans. It used to sit inside the collapsed steps, leaving the reply spinning with nothing to answer.
- **Subagents can ask for permission.** A subagent’s risky command in Accept edits mode now shows the same card, naming the subagent, instead of waiting on a request that appeared nowhere. Swarm workers and workflow steps, which have no way to ask, are told the command wasn’t run rather than left waiting.
- **Theme switching works again.** Picking Light, Dark or System in Settings changes the whole app at once, on phones and on desktop. The app now follows the setting itself instead of waiting for the system to report it back, which it often didn't.

## Performance
- **Leaving a project is quicker on phones.** The main chat stays ready underneath a project instead of being rebuilt while the screen slides away. While it's covered it doesn't redraw for streaming replies, check on remote chats or ask for suggestions.
- **Chats open more smoothly.** The sidebar starts closing before the chat loads, the context meter is counted once the chat is on screen, and each chat opens with only its latest messages laid out.
- **Smoother project pages.** Typing in a project's composer no longer redraws its header and every chat in the list.
- **Less work while a reply streams.** Usage figures are no longer collected from every chat on each update.

## Memory
- **Chats you're done with are let go.** Searching or syncing used to leave every chat it read in memory until the app closed. Only the chats on screen and the last few opened are kept now, and phones let go of the rest when the app goes to the background. Chats changed since the app started stay loaded.
- **The script runtime runs only when needed.** The hidden web view for Python and JavaScript starts with the first script and closes after five minutes without one. The first script after that takes a little longer to start.
- **Diagrams don't pile up.** Only the most recent rendered diagrams are kept in memory.

## Agent tools
- **The agent can use a web browser, where you can watch.** In the desktop app, a model can open pages in a tab of the chat's side panel, read them, click, type, scroll and take screenshots. You see each click marked on the page and can step in at any time, for example to sign in. The browser uses your sign-ins: in Accept edits mode, clicks that look consequential (Buy, Send, Delete and so on) ask you first, and it never types passwords, one-time codes or card numbers. Plan mode lets it browse and read only. Turn it off under Settings like any other tool. Screenshots and key presses other than Enter need Windows.
- **Stopping a command stops all of it.** On Windows, a command stopped by its request being cut off, such as one running on another device, could leave the programs it had started running, holding on to ports and files. They now end with it, as do programs still attached to a command whose own shell had already exited. Programs a finished command leaves open on purpose stay open.
- **Automatic compression keeps track of the work.** When a long chat outgrows its context, the summary the app puts together now lists the files changed so far with where and why, keeps your requests, and carries over summaries the model wrote itself instead of cutting them to a line or two. Compressing again no longer wears earlier details away, though very long texts and lists are still shortened.
- **Accents and symbols survive in PowerShell.** On Windows, a command that read a file with `Get-Content` garbled characters like é and — in most UTF-8 files. They now come through intact. A file in an older Windows encoding needs `-Encoding Default`.
- **`job_kill` waits for the job to end.** It used to say "Stopped" before the processes had gone. Now it answers once they have, or says they may still be running. Stopping a chat is as instant as before.

## Desktop
- **macOS startup.** Added a stand-in for a browser feature that some versions of the macOS web view lack and that the app calls as it starts.

---

# Clanker 1.3.0-beta.37

## Desktop

- **A terminal opens where you left off.** A workbench terminal now starts in the folder the last terminal for that chat used, remembered per chat and project on your PC, instead of always opening in the project root.
- **The tab follows `cd`.** cmd and bash already moved their working folder, and Clanker now reads it; PowerShell doesn't, so the terminal starts PowerShell with a small prompt hook that reports the folder back. The tab is named for the folder it's in, so ten terminals across three repos stay tellable apart.

## Chat

- **What a reply waits on now sits in the message box.** A command awaiting approval, a question from `ask_user`, or a plan to approve shows as a row at the top of the composer, with the command in mono and the answers beside it, instead of a card inside the reply — where a collapsed activity block in compact view could hide it entirely. Answer it there or on the step in the reply; both are the same ask.

## Usage

- **The activity grid is a block that matches the range.** Today, 7D and 30D show 30 days as 3 rows of 10, 90D shows 90 days as 5 rows of 18, and All shows a year in 7 rows, always ending with today. The weekday and month gutters are gone, since the rows no longer line up with weeks; the streaks and the total under the block follow the window you picked.

## Builds and releases

- **Long paths on Windows, again.** The room given to Android's C++ builds for long object paths now covers the app's own build as well, so a beta APK built on Windows gets through `:app:buildCMakeRelWithDebInfo`, where gesture-handler's codegen was dying at 260 characters.

# Clanker 1.3.0-beta.36

## Permissions
- **Three permission modes per chat.** Every chat now runs in one of **Accept edits** (the default), **Auto** or **Plan**. Accept edits runs everything but pauses before a shell command that looks hard to undo (deleting, formatting, force-killing, registry and service changes on Windows too), showing a card on the command itself with **Run once**, **Always allow “rm” in this chat** and **Don’t run**; an allowed word stops that command asking again for the rest of the chat. Auto never asks. Plan lets the model read, search and propose, and refuses anything that changes files, shells out, or moves the mouse until its plan is approved.
- **Shift+Tab switches modes.** The composer shows the current mode beside the attach button; tap it or press Shift+Tab in the message box to cycle Accept edits → Auto → Plan, like other coding agents. On the Opening screen the button picks the mode your first chat starts in, so you can open Clanker straight into plan mode.
- **Plan is a mode now, not a command.** `/plan` is gone; the mode replaces it. Approving a plan hands the chat back to Accept edits and starts a goal to carry the plan out, and chats you left in plan mode keep it after the update. The mode, the allowed commands and pending approvals live on the chat, so they appear the same on your other devices, and a chat waiting on an approval is marked in the sidebar so it can’t hide there.

## Builds and releases
- **Android builds get room for long paths on Windows.** React Native’s C++ modules can’t compile under a deep project folder (like a OneDrive path) because Android’s ninja on Windows refuses object paths over 260 characters. The release plugin now passes `CMAKE_OBJECT_PATH_MAX` into every module’s CMake build, which hashes the leading directories of object paths that would be too long, so `npm run build:all` on a normal Windows checkout finishes its APKs.

# Clanker 1.3.0-beta.35

## Orchestrators
- **Two models, one chat.** Create named planner and executor pairs in Settings and pick them like regular models in main chats. Choose each model’s thinking level separately. Both providers can receive the conversation and tool results.
- **Automatic review.** The planner answers simple questions directly or hands a plan to the executor. It checks progress, revisits blockers and reviews the result. Follow role changes in the work view and see usage under each model. `/plan` still waits for approval.
- **A simpler pair editor.** Search models by name or provider, swap roles, and set thinking levels inline. Select or edit a saved pair from one list.
- **Pairs follow you between devices.** Saved pairs sync to your other devices, arriving after the providers they name so they are usable straight away, and a chat keeps its pair when a provider is merged into another or removed instead of showing as broken. Which pair a device has picked stays that device’s own, like the model it picked.

## Chat
- **Return to the same chat.** Switching to Schedules, Library, Settings or another page and back keeps the chat you had open, including project chats. Starting a new chat or selecting a different one still switches normally.
- **Quieter message footers.** On desktop, hover over a message to reveal its copy/edit or reply controls, model and speed/cache details, and memory/skill update lines. Both user messages and finished replies show a local date and time beside their controls (for example, `Dec 10, 8:15 PM`). Keyboard focus also reveals the footer, touch devices keep it visible, and hovering never shifts the messages.

## Desktop
- **Working back-to-chat buttons.** Settings, Library and Customize now return to the open chat correctly through Expo’s nested navigator.
- **A way back from a Settings tab.** A Settings tab opened in the desktop window gets a back button of its own that goes to the Settings list, since the stack’s button would leave Settings for whichever page the panel replaced.
- **Confirmations you can actually see.** A message the app raises as a system alert on the web and desktop build — deleting a provider or a subscription, a file action, a failed send — now opens the app’s own dialog instead of vanishing silently.
- **More responsive when switching windows and pasting images.** Pasted screenshots are saved asynchronously. File operations no longer queue behind streaming replies, and switching windows no longer forces an extra save and device sync.

## Desktop workbench
- **Syntax highlighting in file tabs.** Open or edit code in the right panel with the same light and dark colours as chat code blocks. HTML and Markdown source views get highlighting too.

## Schedules
- **Send results back to an existing chat.** Schedules created by an agent now default to the chat where you asked, rather than starting a separate thread. Choose **An existing chat** when creating or editing a schedule, or ask the agent to select one by name or chat id. A separate reusable schedule chat and a fresh chat per run remain available. Prompt and workflow schedules both support existing destinations, and an unavailable or moved destination reports a problem instead of silently sending results to a different chat.

## Releases
- **Release notes from this changelog.** A release published on GitHub Actions now carries the matching section of this changelog as its release notes instead of a bare title, and rerunning a build keeps the notes already on the release.

---

# Clanker 1.3.0-beta.34

## Workflows
- **Simpler agent-designed workflows.** Clanker now includes a `workflow-creation` skill that guides agents to group related work, use scripts for predictable checks and avoid parallel steps that could overwrite each other. Disable or remove it in Skills.
- **Turn a routine into a flowchart.** Build it in Workflows or ask an agent to draft it. Connect subagents, scripts and commands with conditions, parallel paths, joins and bounded loops. Reuse earlier results as inputs.
- **Run from chat, the side panel or a schedule.** Save a global or project workflow, then type its slash command or fill in the inputs. Open **View run** to follow progress, stop execution or retry after a failure.
- **Review once per device and workspace.** Definitions sync, but trust and detailed logs stay local. Changes to executable steps require review before schedules can run again.
- **A cleaner Workflows page.** The library lists each workflow as one row with its slash command, step count and a **Run** button, with recent runs below, each with a status mark, how long it took and when. A workflow's page puts its inputs in one form above a step outline, and a run shows its status, workspace, model and device up top, a live **Now running** card with **Stop**, its inputs as a table instead of raw JSON, and a step log whose long output folds away. Reviewing a run lays out each step's full command or prompt in order before **Trust and run**.
- **A visual workflow editor.** Editing a workflow now opens a full-screen canvas. Drag blocks (Agent, Shell, Python, JavaScript, Condition, Join, Loop) in from the palette on the left, or tap one to drop it in the middle. A new block isn't wired to anything, Start included: it's marked **not connected** and won't run until you wire it in, and a block whose last incoming wire you remove goes back to not connected rather than starting with the workflow. A workflow with nothing wired from Start won't save. Each block holds its own fields — an agent's prompt and a model dropdown, a script, a condition's check — and the Start block holds the workflow's inputs, each with its default, a **\*** toggle for required and a delete button. The chevron in a block's header folds it down to a one-line summary. Inputs are now always plain text: the version and branch formats (and their checks, such as turning `beta34` into a version) are gone, and agent steps work out shorthand like that themselves. Pull a wire out of a block's right-hand handle and drop it on another block to connect them, or on empty canvas to open a picker: it has the keyboard straight away, so typing filters it, ↑/↓ and Enter pick, and it can also connect to an existing step. To undo or move a wire, drag its end off the block it leads into: let go on another block to move it there, or on empty canvas to remove it. Conditions have separate **If true** / **If false** handles, loops open their inner steps on the same canvas with a breadcrumb back, and a **{ } value** button on each field inserts inputs and earlier steps' results. The name and slash command sit in the top bar (click to edit) beside a **Global / project** dropdown and **Save**. Left-drag on empty canvas draws a selection box: drag any selected block to move them all together, or press Delete to remove them. Pan by right-dragging (or middle-dragging) the background or by scrolling (Shift + scroll pans sideways), and zoom with Ctrl+scroll, pinch or the controls; on touch screens a one-finger drag on the background pans. On phones the palette becomes a strip along the bottom. Workflows without a saved layout (such as ones an agent wrote) and ones laid out by the old editor are arranged when opened, and **⋯ → Tidy up layout** rearranges any workflow the same way: the longest chain of steps runs in one straight lane, parallel branches get lanes of their own above or below it with room between them, the order within each column is chosen to keep wires from crossing, and a wire that would pass under blocks is routed along a clear lane around them, with long, soft bends out of its port and into its target rather than tight corners.
- **The slash command fills itself in.** A new workflow's command is made from its name as you type (`Nightly checks` → `/nightly-checks`) and keeps following it until you type your own; clear it to follow the name again. Saved workflows keep their command when renamed. Editing a new workflow's inputs or steps no longer stops the command following the name, and saving a workflow you'd changed the inputs or steps of no longer fails with *"This workflow changed. Reopen it before saving."*

## Builds and releases
- **One command puts every platform on the release.** `npm run build:all` builds what its own computer can — the APKs and the desktop app for the system it runs on — uploads the result to the GitHub release named by app.json (publishing that release from the top section of this changelog when it isn’t out yet), and starts CI for the desktop app of the other system, since a desktop app only builds on its own OS. It waits for that run and prints what the release holds, naming any platform still missing. Ask for one target with `--target macos`, `windows` or `android`.
- **Pushing a tag is the release.** A `v<version>` tag publishes the release and builds every platform on GitHub’s runners: Windows, macOS, the Linux cross-build of the Windows installer, and the signed APKs, whose signing key now comes from a secret so no laptop is involved. A suffixed tag like `v1.3.0-beta.34-ci1` tries a build out without touching the release, and a tag whose version doesn’t match app.json is refused instead of dropping its files on the wrong release.
- **The APK build gets room to package.** Packaging the four per-ABI APKs and the universal one in one Gradle run outgrew the Gradle daemon’s 2 GB heap and died in `:app:packageRelease`, so `expo prebuild` now writes `-Xmx4g` into `android/gradle.properties`. The APK job allows an hour instead of 45 minutes, prints the disk and memory it has, and fails with Gradle’s `--stacktrace`, so a failed task names its cause instead of only its own name. `node scripts/build-apk.mjs --gradle-arg <arg>` passes extra flags to Gradle.

## Performance
- **More responsive `/` and `@` menus.** Desktop filtering follows the caret as you type or paste, so picking a result replaces the full query. Slash commands skip file listings, and mention filtering reuses the list instead of probing the disk for every partial name.
- **Faster new project chats on desktop.** The composer no longer waits for two animation frames or for the context meter to read linked project instructions. Suggestions use saved previews for unopened chats instead of loading entire histories. Sending still uses the current instructions.

## Sidebar
- **Highlighted rows keep a gap.** The open chat and a hovered row next to it no longer merge into one tall block: every sidebar row (chats, projects, schedules and the rest) now keeps a small gap from its neighbours, so each highlight reads as its own rounded pill. Rows sit just as far apart as before.

---

# Clanker 1.3.0-beta.33

## Subagents
- **Two-way messages during work.** Subagents can share occasional progress or pause to ask their parent a question. Parents can answer directly or escalate decisions up to the main chat, which can ask you. Nested agents now work in the background and return reports to their immediate parent. Waiting releases worker slots, even with parallelism set to one. A blocked agent that gets no answer is reminded once and then carries on with an explicit *"no decision received"* rather than assuming approval, and messages from below appear on the agent's card beside the ones from above.

## Megaswarm
- **Each role its own model and level.** The planner, the workers and the verifier now resolve a model and reasoning effort of their own — set them in the sheet before a run, or under **Settings → Agent → Megaswarm**, and they're kept for the next one. A team can plan and verify on a strong model while its workers run a fast, cheap one.
- **The board sits beside the chat.** On web and desktop, **Open board** docks the swarm board as a column next to the chat instead of covering it, so tasks, findings and each agent's token use stay visible while you read the run. Drag it wider or narrower and it remembers; a window too narrow for two columns falls back to the popup.
- **One flatter, denser design.** Setup, settings and the board share a single layout — label on the left, control on the right, hairline rows instead of cards, no uppercase section headings or owner pills — and colour now carries one meaning: accent is live, grey is done or waiting, red needs you. The setup sheet shows the team roster before the run starts, and the settings screen lost its three paragraphs of explanation. Rows stay 44px on desktop and full-size to the touch.

## Performance
- **Lower memory use in long replies.** The renderer keeps one reusable snapshot per reply for each of its segment and source lists instead of keeping every earlier version. The context meter reuses finished messages and skips indexing when nothing is compressed.
- **Less work while replies stream.** Chat search and subagent lists reuse results for unchanged messages. Saving a chat reuses earlier summaries and serialized listings without changing the save interval or file format.
- **Lighter device sync.** Clanker avoids repeated chat copies and comparisons, uses platform hashing for large workspace listings and encodes file chunks in smaller batches.
- **Smoother desktop file browsing.** The Files panel renders a window of rows, updates hover feedback only on the affected rows and refreshes folders asynchronously. Open file tabs check for changes without blocking input, and format detection reads at most 8 KiB from the current desktop host instead of loading the whole file.
- **Less background work.** The sidebar groups project chats in one pass, task cards update when their chat status changes rather than on every token, and the project instruction cache has a size limit.

## Models
- **Fetched models bring their real details from llama-swap.** Fetching models from a llama-swap server (and other OpenAI-compatible servers that list the same fields, such as OpenRouter) now reads the reasoning levels the server reports (its `reasoning_efforts`, with **off** added when thinking can be turned off) instead of guessing them from the model name, so a model like Muse Glimmer gets low → xhigh rather than a lone "off". Each model's **input types** come from its listed input modalities: a deployment without vision is set to text only, one that takes video gets **Videos** ticked. A `maxTokens` in the model's llama-swap metadata becomes its **Max output tokens**, and levels from a `thinkingLevelMap` carry their template values.
- **Update models already added.** When a fetch finds new details for models you already have (context window, reasoning levels, input types), the **Select models** dialog offers **Update** to apply them; budgets you set and levels guessed from names are left alone. Before, a fetch only ever filled in models being added for the first time.
- **Meta mark for Muse and Llama.** Meta's Muse models (`muse-glimmer-…`, `muse15`) and Llama models (`meta-llama/…`, `llama-4-…`) now show Meta's blue infinity mark beside their name, like Qwen and the other brands. Server names such as `llama-swap` and `llama.cpp` still don't count as Llama.
- **Context budget defaults to the full context window.** A model whose server reports its context window now gets that whole window as its context budget, shown as e.g. `1048576 (context window)`, instead of three quarters of it. Compression still keeps room in the window for the reply, and counts the system prompt and tools as part of each request, so the old quarter held back was being held back twice. Models with no reported window keep the old fallback, and a budget you type in still wins. Megaswarm workers follow the same rule.

---

# Clanker 1.3.0-beta.32

## Chat
- **Side chat drops its effort row.** The desktop side chat no longer shows a row of effort chips under its header; its thinking level is set from the effort control in its composer, as before, and still applies to the side thread alone.

---

# Clanker 1.3.0-beta.31

## Appearance
- **Max effort reads better.** On a phone, the effort picker at its highest level no longer floods the screen in deep purple or hides the keyboard: the night sky stays faint over the chat, the veil behind the slider keeps the same shape as at lower levels (no more box around it) in a deep indigo, and the keys show through beneath it as they do at other levels. On a desktop, the fade behind the composer spans the whole chat pane instead of stopping at the reading column, and over the max-effort glow the chat fades itself out under the header and composer rather than being painted over, so the glow's own gradients stay visible at the top and bottom.
- **Special effects switch.** **Settings → Appearance → Special effects** turns off the starry backgrounds at max effort — the glow behind the chat, the picker's night sky and the desktop effort card's — leaving the slider's own sparkles. It's on by default and set per device.

---

# Clanker 1.3.0-beta.30

## Chat
- **/btw asks beside the run.** Type `/btw what does this line do?` while Clanker is working and the question goes to the chat's side thread instead of into the chat: the run is not interrupted, nothing is added to it, and the answer is filed under the reply it belongs to. A bare `/btw` just opens the panel. The side thread can think at a level of its own — harder or cheaper than the chat's — and keeps that choice while the thread lasts, without touching the chat's own reasoning effort.
- **/megaswarm runs a named team.** `/megaswarm <goal>` has a lead plan the work into tasks, hand them to a team that runs at the same time in the chat's workspace, then verify and fix what came back. A sheet before it starts takes the goal, the **team size** (2–20 agents including the lead, 5 by default), the reasoning level, and whether to verify. The lead is named **Atlas** and renameable under **Settings → Agent → Megaswarm**. The run sits in a **Megaswarm** card in the chat with its status, how many tasks are done, **Open board** and **Stop**; the board shows every task, who holds it, what the agents have posted, what is blocking them, and each agent's token use beside its name. It opens as a popup, or as a workbench tab when **Swarm board** is set to **Side board** (web). Workers coordinate through a `swarm_board` tool — post a finding, or record a blocker and end the turn — and reading it returns only what changed since that agent last looked, so checking the board costs a few hundred tokens. Swarms run in chats on this computer.

## Models
- **The hardest level a model offers is its ceiling.** A model whose range stops at **high** now gets the biggest thinking budget Clanker asks for at that top stop — 30 000 tokens on 4.5-era Claude, the top budget on Gemini 2.x — instead of the budget the word "high" happens to carry, so the top of the slider means the same on the wire as it looks on screen. Levels below the ceiling still cost what their names say. Where a provider takes the level's name, the name goes out unchanged: that range is what the model reported, and asking for a harder one it never advertised fails the request outright.

## Attachments
- **Linked folders keep their files.** In a chat linked to a folder, sending or editing a message with an image, document or other attachment no longer drops a copy into that folder. The upload stays in chat storage and the agent reads it in place — the message names the path to `read_file` it at, including for a PDF or video a model can't take natively — and an edit no longer keeps a workspace path that has since gone. A chat with its own managed workspace still gets a working copy, reused when its message is edited.

---

# Clanker 1.3.0-beta.29

## Agent tools and development
- **Multiline edits** match across mixed Windows and Unix line endings and detect duplicates across both styles. Search accepts a leading `(?i)` for case-insensitive matches.
- **File search** understands character classes and folder alternatives such as `{src/lib/**,src/components/**}/*.ts`, including files directly in either folder, and `**/` now stands for no folder at all, so `src/**/index.ts` covers `src/index.ts` as well. A `[` or `{` that never closes is matched as the plain text it is instead of failing the search, and a glob that no file can satisfy says so ("No searchable files matched the glob …") rather than reporting a search of nothing. The desktop host matches globs the same way, so searching a paired computer's files answers the same as everywhere else.
- **Two chats, one project, no lost work.** An edit checks the file again the moment before writing, so a file another chat changed in between is refused rather than quietly overwritten, and a read that finished after the file had changed no longer grants permission to edit it. A shell's file list, a moved file and a background job's results replayed later count as reads only when the agent actually wrote the file itself. The context note says when another chat in the project is working, so the agent rechecks before editing.
- **Script cleanup** reports failed file deletions and warns when hidden files saved to a project will be excluded from later snapshots.
- **Python** checks whether a missing input exists on disk and explains snapshot exclusions — oversized and skipped files are named, with a pointer to the shell tool when one is available — and puts the error above the output instead of under it. The Windows shell description identifies its private temporary folder.
- **Developer checks:** `npm run typecheck` refreshes Expo Router's route types before checking (`npm run typegen` does that alone), so a new screen no longer fails on stale route declarations. The background polls, watchdogs and sync retries that held a Node process open are unref'd, so `npm run test:sync` ends without `--test-force-exit`, and a regression test catches timers that would hold it again.

---

# Clanker 1.3.0-beta.28

## Models
- **Pick the model for each task.** A Kanban card's editor has a model button: **Default model** starts the task on whichever model is picked when it starts, or choose any model you've set up and its chat always runs on that one — whether you press **Start**, auto-start picks it up, or an agent delegates it. Cards with their own model show it under their notes, in red when it isn't set up on this device (that task then won't start here until you pick another). Agents can set a card's model too (`board_add` / `board_update`), or start a task on another model (`board_start`) when you ask them to.
- **The side chat can use its own model.** The side chat's model menu now sets its own model, so you can ask a quick, cheap model about a chat that runs on a big one, or the other way round. **Same as the chat** at the top of the list goes back to following the chat's model, which is still the default and the cheapest, since it reuses the chat's prompt cache.

## Chat
- **Retry the step, not the whole run.** Temporary API and connection errors retry the latest model request after **5, 10 and 20 seconds**, leaving completed steps and tool calls alone. Subscription requests switch to an available signed-in account first, then wait for quota to reset when all accounts are exhausted (or the selected account in manual mode). Reset times from error responses and usage windows are kept in full, including weekly limits; if none is reported, Clanker checks usage and falls back to a five-minute cooldown. Stop cancels a pending retry immediately. Invalid credentials and bad requests do not loop, and a response that has already streamed is not replayed.
- **Reply detail controls both folds.** Under Settings → Appearance, **Compact** keeps the work collapsed with the current step shown while running, **Normal** opens the work with summaries collapsed, **Detailed** opens the current summary and collapses the previous one when the next summary starts, and **Verbose** opens the work and every summary while keeping each summary header visible, so you can collapse or reopen individual groups. Once the reply finishes, Compact, Normal and Detailed collapse the work; Verbose keeps the work open but folds its summaries. Steps opened by hand during the reply reset when it finishes, and everything can still be reopened afterwards. Expanded progress notes use the same readable text colour and paragraph formatting as the answer, rather than looking greyed out; tool and thought summaries stay muted. Steps inside expanded summaries are indented to the right at every detail level.
- **Ask in side chat on the phone.** Hold chat text to select it and the toolbar now has **Ask in side chat** next to **Ask Clanker**, as on the desktop: the workbench slides in on the side chat with the text quoted in its box. Text picked in the side chat's own thread reads **Ask again here**, and text selected in a widget gets the same option. It shows once the chat has started, and needs the new Android build.

## Devices
- **One provider, not two, after pairing.** A server set up on each device before pairing is now recognised as the same one when one device reaches it at its LAN address and the other at its public address (or lists the other as an alternative address), so it no longer turns up twice. Copies that earlier syncs had already doubled up are joined the next time the devices sync: the merged provider keeps both addresses and every model from either copy, and chats, schedules, background-task models and subagent models move over to it.
- **No more endless syncing over a shared provider.** When the device with the older copy started every sync, the two copies never became one: each sync merged them again on that side and then skipped sending the result, so the devices synced over and over about once a second.

## Schedules
- **Pick the device that runs it.** Each schedule now runs on one device, and only there: **Runs on** in its form and on its page, set to the device you make it on unless you pick another of your paired devices. Its chats still sync everywhere, and **Run now** on any device asks the one it's set to (which needs full access there). Agents pick one with `device` in `schedule_create` / `schedule_update` (this device by default), and `schedule_list` shows it. Schedules from before keep running where they last ran (or on your computer if they never ran), and that device fills in **Runs on** the next time it opens.
- **Automatic, now experimental.** The old way — whichever device is online when it's due, computers first — stays as **Automatic (experimental)** in the same picker.
- **No more runs on two devices at once.** A device that had just opened or woken could catch up a run before syncing had told it another device already made it, and a device that couldn't be asked whether it had run it counted as agreeing. A schedule set to one device can't have either problem, and any other device's claim on it is now refused, including from devices on older versions. Automatic schedules now wait 30 seconds after the device wakes before running, need every device online to agree, and catch up a missed run only once every device that could have made it has said it didn't.

## macOS
- **Clanker on Apple Silicon Macs.** The desktop app now runs on macOS 13 or newer. `npm run desktop:build` on a Mac writes `Clanker.app`, a dmg and the updater archive, and the workbench, terminals, the web version, dictation and live voice work as on Windows with **Cmd** in place of **Ctrl**. Build steps and permissions are in `desktop/README.md`.
- **Computer use on macOS.** Screen capture, window listing and focus, clicks, typing and the accessibility tree are implemented natively, behind Screen Recording and Accessibility permissions that **Settings → Computer** lists with buttons to their panes. The orb, live mode, the Esc Esc stop and the safety rules work as on Windows.
- **Notifications and updates.** A reply that finishes while Clanker is hidden or in the background posts a banner; clicking it brings Clanker back and opens the chat. Updates download the `_aarch64.app.tar.gz` release asset, check it against the SHA-256 GitHub lists, swap `Clanker.app` for the new version and reopen.

---

# Clanker 1.3.0-beta.27

## Voice dictation
- **Talk instead of type.** The composer's microphone button starts dictation and the words go in wherever the cursor is. It all happens on the device. **Parakeet TDT 0.6B v3** covers English and 24 European languages, keeps the punctuation and paragraphs, and runs several times faster than you speak; **Whisper large-v3-turbo** covers 99 languages and accepts a hint of words to listen for. **Nemotron Labs Unified 0.6B** is NVIDIA's newer Parakeet-family model: English and 24 European languages, punctuation and capitals kept, about 370 MB on disk, and it works out which language you're speaking on its own — the other model offered on the computer next to Parakeet, since Whisper needs the phone. **Settings → Voice** picks the model (each one downloads once and shows what it costs on disk), the language, and the **Words it should know** that a model would otherwise mishear. Under **Accuracy** you choose whether it learns names from the chat as you go, puts words on the screen while you speak, and tidies the transcript afterwards.
- **The composer becomes the recorder.** While you dictate, its bottom row turns into one pill: **Cancel**, the microphone's level running right to left across the middle, then **Stop** to keep the words in your draft or **Send** to finish and send them straight away. Enter does the same as **Send**. What's left above the text is only what needs reading: a part that couldn't be heard, the polished transcript with **Undo** to bring your own words back, and errors.

## Computer use (desktop)
- **Clanker can drive the computer.** **/computeruse**, or just ask: it looks at the screen, moves the mouse and types, and reads the buttons and fields apps publish. **Settings → Computer** sets what it may do — **Observe only** (look and point, never touch), **Ask first** (clicks on Send, Delete, Pay, Submit and the like ask you first) or **Automatic** — along with a **Session limit** and the list of things that are **Always blocked**. Clanker gets out of the way while it works, and an orb on the screen says what it's doing, with **Stop** and **Esc Esc** ready the whole time.
- **The orb replaces the strip.** A small orb sits at the top left while Clanker works — drag it anywhere and it stays where you left it. Its label runs through **Listening**, **Hearing you**, **Speaking**, **Working**, **Using the computer** and **Needs your OK**, and the bar beside it shows what you said and what Clanker is doing. A click opens its menu: **Resume**, **Mute microphone**, **Open Clanker** and **Stop**. It leaves itself out of the screenshots the model sees, so it never turns up inside what it's looking at.
- **Answer it there.** When a task needs your OK or an answer, the question opens in the orb with its buttons — allow it or refuse it without hunting for the chat — and the bar closes once it's answered.
- **Nothing is painted over your screen.** The live preview of your desktop and the ring over each click are gone: a picture of a screen the model was about to change mostly distracted it, and the ring hid the thing being clicked. Only the marks from **Computer: show me** are drawn now, and that layer appears just while the marks last. In their place is **Think before each step** — off (the default) has the model answer at its lowest effort for every step, which makes a long task considerably faster; on when a harder task needs the extra thinking.
- **Your mouse stays yours.** Moving the mouse or typing alongside Clanker no longer pauses the session — only the lock screen and a security prompt do. The **Esc Esc** escape also ignores Clanker's own clicks and **Alt+Esc**, so it doesn't trip on what it typed itself.
- **Say it instead of typing it.** The computer button in the chat box starts a session whenever computer use is on: the orb listens with the same on-device dictation as the composer, and your chat's own model does the work. **Live mode** is the optional extra on top — with a realtime model picked, it hears you, watches the screen and talks back as it goes, and **Speak the steps** has it say what it's doing out loud. That needs an OpenAI or Gemini API key under Providers, since OpenAI-compatible servers and subscription logins have no realtime API; without one, the settings screen says so and the button still works with dictation.
- **Ask it to stop.** 'Stop controlling the computer' now ends the session from inside the chat (**Computer: stop**), plan mode included. While a session runs, Clanker won't also run shell commands or send subagents off to poke the same desktop, and another chat can't take the mouse until it ends.
- **Fewer stumbles.** Opening an app that's already open brings its window forward instead of starting a second copy, and it says so when it couldn't confirm the window came to the front. Clicks and keys go to the app being driven rather than landing in Clanker's own window when that one had focus. A busy window's list of buttons and fields gives up after a few seconds instead of hanging every step after it, an action that arrives in the middle of another is refused rather than cutting in, a session that was interrupted resumes against what's on screen now, and PowerShell no longer flashes a console window.
- **Hiding Clanker covers everything.** **Hide Clanker while working** now applies to plain chat and dictation as well as computer use, and it only minimises the main window — the orb stays on top either way, so a session you started from a hidden window is still yours to stop.

## The workbench on phones
- **The side panel now fits a phone.** Open it with the button at the right of the chat's top bar (**Ctrl+Alt+B** on the desktop) and it fills the screen, sliding in from the same side it occupies on a desktop: **Files**, **Side chat**, **Subagents**, **Kanban**, **Browser** and **Terminal**. **+** adds or switches a tab, **×** closes one, and back returns to your chat with the tabs intact. A new workbench starts empty rather than with a Files tab nobody asked for, and it isn't saved until you open something in it.
- **Browser and commands on the go.** **Browser** opens a page inside Clanker with an address bar and back. **Terminal** runs a command in the chat's workspace on the phone — one at a time, up to 60 seconds, in the Android build with shell support (iOS has no local shell). On the desktop and in the web client the same tab is the interactive terminal, and opened files come with it.
- **The board and subagents are everywhere.** A chat's **⋯** menu opens its Kanban board and its subagents in the workbench on every device, not just on a wide desktop window. The board's stages swipe sideways to reach the rest, and Subagents counts **All** and **Running**.
- **Swipes stop fighting.** Swiping a wide table, a code block or a widget sideways no longer drags the sidebar or the workbench along with it, and a swipe is for closing whichever panel is already open.

## Attachments
- **Videos.** Pick a video from your library, paste one copied on the phone, or choose one on the desktop, and it goes to the model whole — up to 50 MB, and to any model you've turned video input on for. Its size in the context meter is worked out from how long it is (about 300 tokens a second) rather than its weight in bytes. The camera button still takes photos.
- **Drop files on the window.** Drag anything onto the desktop app and the composer shows **Drop to attach**: images, videos, documents, code — any type, several at a time. Folders in a drop are left out, since they have no bytes to send.
- **Paste files copied in Explorer.** Ctrl+V in the desktop app now attaches the files you copied in the file manager, which the window's paste event never carried. It waits for the clipboard when another app is still holding it, and works out an image's or video's type from its name when the copy doesn't say.

## Chat
- **The top bar reads as three shapes, not four.** The chat's menu and the workbench's button share one capsule at the right, the side the panel slides in from, and the model's pill sits beside the sidebar button and takes the width the buttons leave, so long model names aren't cut short.
- **Fewer interruptions.** What used to come up as a system dialog — a file too large, a paste that failed, `/goal` with nothing after it, `/compact` with nothing to summarise, live mode failing to start — now shows as a card inside the app.
- **The panel follows the screen you're on.** Each chat and each project keeps its own workbench, so opening a chat from a project page shows that project's files and board, and a chat that hasn't started yet gets one ready for its new files.

## Desktop
- **The sidebar holds the pages.** Schedules, Library, Skills, Plugins and Usage sit under Search in the sidebar instead of down a separate icon rail. **Ctrl+Shift+S** or the sidebar button folds the whole thing away, which leaves a slim rail; while it's folded, the chat's top bar grows the button to bring it back. Search covers individual schedules as well as chats.
- **Dragging the edges is smoother.** Resizing the sidebar or a workbench divider now applies at most one width per frame, holds off the hover shading of everything the pointer passes over, and leaves the workbench's panes alone while the width moves. Long chat titles in the sidebar measure themselves through one shared observer instead of a timer per row, so opening and closing chats no longer stutters.
- **The overlay is only the overlay.** The orb and the mark layer no longer show the main window's sidebar through them, and no longer sit on a black background before their own content has drawn.

---

# Clanker 1.3.0-beta.26

## Context
- **The meter shows what the model really saw.** Clanker estimates token sizes from characters, which comes out low for code, numbers and images, and leaves out what it doesn't count. Now each request's count from the server is kept next to its estimate, and later estimates are read against it, so the context meter, the usage figures and the note the agent sees show the size as the server counts it — context notes included.
- **Compression happens before the window runs out.** The trigger and target in Settings → Chat are now applied to the whole request in real tokens, not just the history, and the trigger also leaves room in the model's context window for the reply. Long chats stop dying at the end of the window and compress on the way there instead.
- **A full window says so.** When a reply is cut off by the end of the context window, the chat throws away the truncated half and asks again with less history, up to three times. When there's no room left to make, it stops and says **The context window is full. Compact the chat with /compact, or start a new one.** Subagents stop with **Stopped: its context window is full**, and the side chat says the same.
- **Cut off at the output limit.** A reply that stops at the cap on output tokens now says **Cut off at the output token limit** instead of ending as if it had finished. A tool call whose arguments were cut off partway isn't run — the step shows why. Works on Anthropic, OpenAI and ChatGPT subscriptions, Gemini and Antigravity, Ollama, and models on your phone; where a server doesn't say which limit it hit, Clanker works it out from the window size and the token counts.
- **Slightly smaller requests.** Background jobs whose result the chat has already read drop out of the context note, which otherwise goes with every step. `job_output` still lists them all.

---

# Clanker 1.3.0-beta.25

## Schedules
- **Make and change schedules yourself.** **New schedule** on the Schedules page, or **+** next to **Schedules** in the desktop sidebar, opens a form: an optional name, the instruction, how often it runs and at what time. It can run every day, on weekdays, on the days of the week you pick, on a day of the month, every hour, once on a date you pick from a calendar, or on a cron expression. As you change it, the form says when it runs next. Under **Advanced** you choose its model, what happens to missed runs, its time zone and a run limit. A schedule's page has **Edit** (the pencil at the top) to change it in the same form, which also has **Delete**. On the desktop the form opens as a dialog. You can still ask a chat to set one up.
- **Stop after a number of runs.** Set **Run limit** to have a schedule stop after that many runs, for example a reminder on the next five mornings. Only runs at their set time count, not **Run now**. The schedule's page shows how many it has made, and **Start counting again** sets it going for another round. Raising the limit lets it carry on from its next time. Chats can set a limit too. Update all your devices: older versions don't know about the limit and could keep running the schedule.
- **Runs go to the same chat by default.** New schedules now add every run to one chat, so each run can build on the ones before. Pick **Starts a new chat** to get a fresh chat each time. Schedules you already have keep their setting.
- **Moving a schedule to another project moves its runs.** A schedule that adds to one chat starts a new chat in the new project at its next run, instead of carrying on in the old project's chat.
- **Changing the time zone doesn't run it at once.** Before, a new time zone could make a time that had just passed count as missed, so the schedule ran straight away.

## Task board
- **Paste images into tasks.** While adding or editing a task, paste an image anywhere in it, or add some with the image button. Cards show them small; click one to see it full size. **Start** gives the chat that works on the task its own copy of the images, along with the task. Images sync with the board. Deleting a task, or taking an image off one, deletes the image. When auto-start picks up a task whose images are still coming from another device, it waits up to two minutes for them.

## Subagents
- **Picking a default subagent model no longer blanks the screen.** After you chose a model under Settings → Agent → Subagents → **Default subagent model**, the Subagents screen went black and stayed that way. It now shows the model you chose.

---

# Clanker 1.3.0-beta.24

## Task board
- **A Kanban board in the side panel.** On the desktop, open **Board** from the right side panel's tab launcher or a chat's **⋯** menu → **Task board**. It has five columns: **Backlog**, **Ready**, **In progress**, **Review** and **Done**. All the chats in a project share the project's board, and a chat outside a project has a board of its own. Add tasks with **+**, edit one by double-clicking it, and drag cards between columns or up and down. Right-click a card, or use its **⋯** button, to move, edit, start or delete it.
- **Hand tasks to agents.** **Start** on a card opens a new chat that works on that task, with the task as its goal, so it keeps going until the task is done. You can watch it or carry on with something else. The card moves to **In progress** and shows a link to its chat, with a green dot while the chat is working. When the chat finishes, the card moves to **Review** with the chat's report on it. If the chat can't finish the task, the card goes back to **Backlog** with the reason in its notes.
- **Auto-start.** Turn on **Auto-start** in the board's toolbar and Ready tasks start on their own, top first, each in its own chat. Choose how many run at once (2 to start with). Only the device that turned it on starts tasks, so two devices never start the same one. For a project in a folder on one computer, that computer starts them.
- **Chats can manage the board.** Agents can read the board, add tasks (alone or many at once), edit and move them, delete them, and start a task in a new chat when you ask them to delegate. The context note tells them when the board changes. Subagents can read and add tasks but can't start or delete them. You can turn these tools off in Settings → Agent → **Task board**.
- **Boards sync.** Boards sync with your paired devices, and changes made on two devices at once are combined task by task. The board of a temporary chat, or a chat with sync off, stays on its device. Deleting a project deletes its board too. Deleting a chat that was working on a card puts the card back in **Ready**.

## Schedules
- **Have tasks run on their own.** Ask in any chat for something to happen regularly or later, for example "every weekday at 8am, summarise the news" or "remind me on Friday at 5pm to send the report". The chat sets up a schedule and tells you when it runs next. Ask again to change, pause or delete it. Each run sends the schedule's prompt as a new message, marked **Sent by a schedule**, and you get a notification when the reply is done. A scheduled run doesn't stop to ask you questions: it makes its best guess and says what it assumed.
- **Runs on whichever device is online.** Schedules sync to all your paired devices. When one is due, a device with Clanker open runs it, computers first, and only one device runs each time. A phone counts while it's open or has **Stay reachable** on. Schedules in a project that lives in a folder on one computer run on that computer. Update all your devices: older versions don't get schedules and don't run them.
- **Choose what each run does.** Each schedule can start a new chat every time, or add every run to the same chat so it can build on the ones before. You also choose what happens when no device was online at the time: **Catch up once** runs it when a device comes back within 24 hours, however many times it was due. **Skip it** leaves it until the next time.
- **Schedules in the sidebar.** On phones, **Schedules** in the menu lists them with when each runs next and a switch to pause it. On the desktop, the chat panel has a **Schedules** section you can fold away. Open a schedule to see its prompt and next run times, change its settings, open the chats its runs made, **Run now**, or delete it. You can turn the schedule tools off in **Settings → Agent → Files & code**.

## Devices
- **Connect from any network is back on Android.** The 1.3.0-beta.22 APKs were built without the library that connects devices on different networks, so Settings → Devices had no **Experimental** section and no **Connect from any network** toggle. The APK build now stops when that library is missing, unless you pass `--no-p2p`. It also warns about any CPU types whose APKs won't have it. For now only the 64-bit ARM APK (arm64-v8a, most phones) and the universal APK include it.

## Subagents
- **Chats can hand work to subagents.** On phones and the desktop, a chat can start subagents: helper agents that each take one task with a short brief, work through it with their own tools, and report back. Several can run side by side, and a subagent can start subagents of its own if you allow it. They're on by default; set the **Subagent parallelism limit** to 0 to turn them off.
- **Chats ask before using subagents.** A chat does the work itself unless you ask for subagents. When a task is big enough that subagents would clearly help, it asks you first and says what it would hand off and why. Subagents likewise start their own only when their brief allows it. To change this, say so in your custom instructions or in a project's AGENTS.md or CLAUDE.md, for example "Use subagents whenever they help" or "Never use subagents".
- **Subagent settings.** Settings → Agent → **Subagents** sets the **Subagent parallelism limit** (how many run at once across the app, 5 to start with, 0 for off) and the **Maximum recursion depth** (how many levels of subagents can start more subagents, 1 to start with). Type either number or step it with **−** and **+**; neither has an upper limit. The screen also sets the **Default subagent model** (the chat's own model unless you pick one) and the **Models agents may choose** from when they start a subagent. These settings sync between your devices.
- **Subagents work in the background.** A chat that hands work to subagents gets on with the reply at once instead of waiting for each one. It's told to leave most of the work to them: usually it ends its turn and the reply shows **Waiting for N subagents to report**. Each report comes back to it as soon as that subagent finishes, so it can review the work and act on it while the others carry on, then wait again for the rest. Reports that come in while it's still working reach it between steps, and reports that arrive together come in one message. They show in the chat as a folded **Report from …** line you can open. Steering the reply, **Answer now** and **Stop** still work while it waits; stopping the reply stops its subagents.
- **Chats can redirect a subagent mid-task.** A chat can send a working subagent a message, which it reads before its next step, for example when you change what you want. Chats are told not to micromanage: no status checks or step-by-step directions, only messages when a task has to change. The subagent's view shows each message where it came in.
- **Watch subagents work.** Each subagent shows as a row in the reply with its model, steps and time; tap it to see its brief, every step and its report. On the desktop, the **Subagents** tab in the right side panel lists every subagent in the chat on screen, nested under the one that started it, with **Stop** and **Report now** buttons. On phones, open it from the chat's **⋯** menu → **Subagents**.
- **Subagents stay in their lane.** They can't ask you questions, keep todo lists, set goals, save memories, change skills, present files, run background jobs or control your phone, and they have to read a file themselves before they change it. Stopping a reply stops its subagents too, and their usage counts in Usage under the model each one used.

## Usage
- **ChatGPT subscription chats use less of your limit.** On GPT-6.2 and newer models, Clanker's instructions were charged in full at every step of a reply, because of where they went in the request. They're now sent where they can be cached, as Codex does.
- **Chats stay on one account.** With several accounts on one subscription, a chat could switch accounts between steps, and each switch lost the cached history and paid for it again. A chat now keeps its account while it's active, unless that account hits its limit. Separate chats still spread across your accounts.
- **Fewer steps per reply.** Chats and subagents are now told to make tool calls that don't depend on each other together, such as reading several files at once. Each step sends the whole chat again, so fewer steps use less.
- **Claude through OpenRouter is cached.** Chats with Claude models on OpenRouter now ask for prompt caching, so long chats cost much less. Before, every step paid full price for the whole history.

## Stopping
- **Stop works at once.** Pressing **Stop** ends the reply straight away, even when a command, script or plugin call is slow to finish or a model on the phone is still loading. Before, the reply kept spinning until whatever it was running finished. Running commands are killed with everything they started, and running Python or JavaScript is stopped. **Answer now**, a subagent's **Report now** and stopping a side chat or a compaction are just as quick.
- **Stop ends everything the reply started.** Stopping a reply now also stops its subagents and kills the commands and scripts it started as background jobs. Before, its subagents stopped only once the command under way had finished, and background jobs kept running. Other chats keep going, including chats in the same project and ones the reply started from the task board.
- **Stopping one subagent stops only that one.** **Stop** on a subagent ends it and the subagents it started, along with the commands they're running, at once. The reply and its other subagents carry on. A stopped subagent no longer holds a subagent slot while its last command finishes, so subagents waiting in other chats start straight away. **Stop** and **Report now** on a subagent also work in chats that run on another of your devices. Before, they did nothing there. Update Clanker on both devices for this.

## Files
- **Open a file in another app.** The file cards under a reply now have a button on the right for opening the file in another app. On the desktop it's a split button, as in Explorer. The left side shows the icon of the app it opens in and opens the file there. The arrow lists the apps Windows suggests for that type of file, with the default marked, plus **Choose another app…** (Windows' own Open with dialog) and **Show file location**, which opens Explorer with the file selected. Clanker remembers the app you last used for each type of file, so a .html file opens in the browser you picked last time. Until you pick one, the button uses Windows' default app. On Android the button gives the file to the system, which opens your default app or asks which app to use.
- **Files open beside the chat on the desktop.** Tapping a file card, a file named in a reply or a file from a remote chat now opens it in the right side panel, next to the chat. Before, web pages covered the chat with a full-window preview, and other files opened in another app. In a window too narrow for the side panel, files open as before.

## Composer
- **No more gap under the desktop composer.** The tray under the message box (project, **Files**, **Plugins**) now reaches up behind the box's rounded bottom corners. Before, the dark background showed through in those corners.

## Chat list
- **See which chats are waiting on you.** When a chat asks you a question, its spinner in the chat list changes to a **?** icon, so you can tell it's waiting for your answer rather than still working. A chat with a plan waiting for approval shows a map icon. This also works in the web version.

## Performance
- **Faster chats with large file lists.** Replies check a page of files at a time. Older replies and large file sets offer a preview button instead of starting every copy of the same game or app as you scroll.
- **Less work while a reply streams.** On Android and desktop, new text and tool updates now refresh the active reply without refreshing the whole message list. The chat sidebar also uses less temporary memory, and the text fade skips redraws when new text has just arrived.

## Selecting text
- **Select across paragraphs on the desktop.** Dragging the mouse over a reply now selects as many paragraphs, lists and code blocks as you like. Before, the selection stopped at the edge of the paragraph you started in. Dragging up at the bottom of a chat to select text no longer counts as pulling for a new chat.
- **Ask about text in widgets.** On the desktop, selecting text inside a widget shows the same toolbar as the rest of the chat: **Copy**, **Select all**, **Ask Clanker** and **Ask in side chat**. On Android, the menu over text you select in a widget has **Copy** and **Ask Clanker**.

---

# Clanker 1.3.0-beta.22

## Widgets
- **Widget buttons that send or copy work.** A widget's **Submit for marking**, **Explain this step** or **Copy my answers** button now sends its text as your next message, or copies it, on the desktop and on phones. On the desktop, clicks inside a widget never reached the app, so it treated every send and copy as one you hadn't asked for and dropped it. Links in widgets open in the browser on the desktop again too, and only once.
- **A widget says why it can't send or copy.** When a send or copy is refused or fails, a red note under the widget says why for a few seconds: the message is over 16,000 characters, it's a slash command, the widget isn't in a chat, or the clipboard refused the text. Before, nothing happened. Messages that are too long are no longer cut off without warning.
- **What you put into a widget follows you to your other devices.** Answers, ticked items, slider settings and other input a widget saves now sync with its chat, so a quiz you start on your phone carries on from the same place on the desktop. A widget that's already open reloads when new input arrives from another device. Widgets in temporary chats, side chats and chats with sync turned off stay on the device you used them on. Input saved before this update stays on its device until you change it again. Update both devices for this to work.

---

# Clanker 1.3.0-beta.21

## Projects and sync
- **Open large projects and chats with less waiting.** On phones and desktop, a loading indicator appears while the page opens. Files load in batches, and a chat no longer waits for a folder search to show messages that mention files.
- **See what's syncing.** A rotating icon marks active projects and chats in lists. Open one to see which device is checking, copying or verifying files, how many files are changing and how much of a large file has transferred. Chats with sync turned off say so.
- **The file list keeps up.** A project or chat listing refreshes itself while another device sends files, instead of waiting for you to leave the page and come back. Only one scan of a folder runs at a time.

---

# Clanker 1.3.0-beta.20

## Desktop
- **Start a chat in a project from the sidebar.** Hover over a project under **Projects** and click the new-chat button next to the pin to open a new chat in that project.
- **Project folders follow AGENTS.md and CLAUDE.md.** In a project kept in a folder on your computer, chats now read the folder's AGENTS.md, CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md and follow them as Codex or Claude Code would, including files they pull in with **@path**. A CLAUDE.md that only points to AGENTS.md doesn't add it twice. Chats also read the AGENTS.md or CLAUDE.md in a subfolder before working in it. Edits to these files apply from the next message.
- **Chats don't commit or push to git unless you ask.** With the shell on, a chat leaves its changes uncommitted and tells you they're ready. It runs `git commit` or `git push` only when you ask in the chat, or a saved memory says you want that done automatically. Asking for a commit doesn't mean a push.
- **Edits keep Windows line endings.** Edits to files that use Windows (CRLF) line endings no longer fail when the changed text spans several lines, and new lines match the rest of the file instead of mixing in Unix endings. This applies to edits in a project's folder and on paired computers, and to files a chat rewrites.
- **Chats know they're on a computer.** On the desktop app, chats are told they run on your computer, with its own shell and installed programs such as git and node, instead of a phone with only basic Android commands.
- **Command output isn't dressed up as errors.** In Windows PowerShell, progress and notices that git, npm and similar programs print no longer come back as red `NativeCommandError` blocks. Commands that worked look like they worked.

## Study
- **Study mode turns itself on when you are learning.** When you ask to be taught a topic, revise for a test, or get help understanding homework rather than the answer, the model can now switch the chat into study mode by itself and tells you it did. The study bar shows it was turned on for you; tap **×** or send **/study off** to leave. When you ask for straight answers again, it switches back off. Once study mode is off in a chat, only you turn it back on with **/study**. Turn this off under **Settings → Tools → Study**. It needs the Study plugin.

---

# Clanker 1.3.0-beta.19

## Devices
- New messages travel between file chunks, including while an attachment is being copied.
- Clanker verifies received files before replacing a copy and checks for edits made during transfer. If a folder changes during sync, automatic sync retries it. Update both devices for these checks in both directions.
- **Settings > Devices** shows progress for the current file, average speed and files left in its folder. **Sync now** compares file contents on both devices even when the folder previously appeared up to date.

---

# Clanker 1.3.0-beta.18

## Desktop
- **An installed update isn't offered again.** Clanker beta.17 on Windows took itself for beta.16, so it kept offering beta.17 however often it was installed. It now goes by the version that's really installed, and shows the right one in Settings. Beta.17 offers this version by itself; if you pressed **Dismiss** on beta.17, it still does.

---

# Clanker 1.3.0-beta.17

## Desktop
- **Clanker updates itself on Windows.** It looks for a new version when it starts, or once a day, and offers it as the phone app does. **Update** downloads the installer, checks it against GitHub's checksum, then closes Clanker, installs it and opens it again; a reply being written at that moment stops. **Settings → Updates** has the same options as on the phone. Versions before this one can't update themselves, so install this one by hand.

## Updates
- **A beta offers the next beta.** On a new install of a pre-release, **Include pre-releases** starts on, instead of saying you're up to date until a stable release comes out. A choice you've already saved stays.

---

# Clanker 1.3.0-beta.16

## Chat
- **Paste images into a message.** Copy an image or take a screenshot, then press **Ctrl+V** in the message box on desktop, or tap **+ → Paste image** on a phone.
- **Bold words in diagrams.** Models write **bold** in flowchart labels, where Mermaid used to show the asterisks; such labels now render the bold, and lists or headings starting a label stay as written.
- **Codex chats hit their prompt cache.** Requests from a chat now carry its chat as a cache key, so the ChatGPT server holding the conversation's cached prompt is found instead of missed — later turns answer faster and cost less.

## Devices
- **Connect from any network** (experimental, off by default): **Settings → Devices → Experimental** connects your devices without a VPN or the same Wi-Fi. Turn it on on both while they can reach each other. They find each other through public servers of the iroh library, which see when and from where they connect but not what they send.
- **Syncing over a VPN such as Tailscale works both ways.** A device now keeps the address a paired one calls from, so a computer reaches a phone that can't tell its own address, and an address isn't forgotten because the VPN was off for a moment.
- **A lost connection doesn't hold up syncing.** When a device goes silent mid-sync, as when a phone leaves Wi-Fi, the sync ends and is tried again instead of waiting forever. A device that can only call, and not be called, no longer flickers between online and offline.
- **Syncs that hit trouble finish the job.** A file transfer that fails — a write error, a device that went away mid-copy — now says **Sync incomplete** on both devices and stays eligible, so the next pass retries it instead of quietly treating it as done; a chat that arrived without its attachments gets just the missing files next time.
- **Nothing is lost mid-sync.** An edit made while a sync is on its way is no longer marked as already sent, and requests that arrive during a sync share one fresh pass, so late edits always go over.
- **File changes sync on their own.** Writing or deleting files in a workspace wakes auto sync the same way editing a chat does, and syncing one folder no longer rescans every workspace after each transfer.
- **It retries itself.** A sync that fails for a transient reason tries again after a short, growing wait, and bringing Clanker back to the foreground syncs with peers that stayed online — no new edit needed to kick it off.

---

# Clanker 1.3.0-beta.15

## Chat
- **Steering folds the work.** When you steer a running reply, the work above your message folds away — even in Verbose. Tap **Worked for…** to read it again.
- **Runs of tool steps sit under one line.** The steps between stretches of text tuck under a line saying what they did — "Ran commands, read a file, searched the web" — with a spinner while they run and a count when any failed; tap it to open them. The "Searched N websites" chips start folded too.
- **Exports keep the work.** A chat's Markdown export now carries the tool calls with what was passed and what came back, sources, background jobs, and the thinking, quoted apart from the reply — not just what was said.
- **A too-tall image is described, not fatal.** Some APIs reject any image over 200× longer than it is wide (a sprite strip, a collapsed screenshot) and fail the whole request. Such an image is now named to the model instead, and the reply goes on.
- Opening a chat from the sidebar while a project is open no longer restores the chat that was behind the project.

## Desktop
- **Close it without stopping it.** **Settings → Desktop** sets what closing the window does: **Minimize to tray** puts only the window away while replies, background jobs and sync carry on, or **Exit** quits.
- **Start in the background.** Clanker can start with just its icon in the taskbar's hidden icons. Click the icon, or start Clanker again, to open the window.
- **A web version on the same backend.** Open Clanker in your browser from **Settings → Desktop → Open web version** or the tray icon's menu: the same chats, settings and running replies, live in both, even while the window is put away. It's only reachable from this computer.
- **Workbench panes become windows.** Float a pane out of the sidebar — its title-bar button or a tab's **Move to a floating window** — and it floats over the app: draggable by its title bar, resizable, placed wherever you like. Drop it on a sidebar pane to dock it there, dock it back from its title bar, or send a single tab home with **Move to the sidebar**. A browser tab steps aside, with a note, while a floating window covers it.
- **Side chat.** The workbench's **Side chat** tab asks the chat's model about the conversation on screen without adding anything to it: the answers come from the chat as it stands, and an answer can look things up with the read-only tools — files, search and the web — leaving the chat and its files untouched. Each chat keeps its own side thread.
- **Selecting text in a chat raises a toolbar** — Copy, Select all, **Ask Clanker** to quote it in the chat's box, and **Ask in side chat** — as on the phone.
- **Windows notifications.** A reply that finishes, or stops to ask something, while Clanker's window isn't in front — in the tray, minimised, behind another app — raises a Windows notification; clicking it opens the chat.
- **The workbench's top bar is quieter.** The Files, browser, side chat and terminal buttons are gone from above the tabs — the split and sidebar buttons stay. The same things open from a pane's **+** and its launch list, and **Ctrl+\`** still jumps to a terminal or starts one.
- **A short chat starts at the top.** When a chat is shorter than the window, its first message now sits just under the header with the free space below the last reply, instead of the whole chat hanging off the bottom of the window.
- **Context meter on by default on desktop.** The composer's context ring shows from the start on a computer — **Settings → Appearance → Context meter** still turns it off; on a phone it stays off by default.
- **Drag tabs around the workbench.** Grab a tab and drag it to a new place among its pane's tabs, into a half of a split, into another window's tabs, onto the sidebar to dock it there, or onto nothing to open it as a floating window of its own. The place it would land is shown while you drag; letting go early is just a click.
- **Tabs make room for themselves.** Titles fade out behind the pin and close buttons instead of shifting them, tabs narrow so more fit in a strip, and the strip scrolls to show the open tab when a chat's workbench changes.
- **A Files tab with no folder can be pinned too.** A pinned explorer without a workspace of its own follows whichever chat or project is on screen.

## Devices
- **Pairing works both ways.** **Settings → Devices → Add a device** shows a QR code and a link on any device. Scan or open it on the other, and the two are paired with each other, phone to phone included. Pick **Full access** or **Sync only** as you make the code, and change it later on either side. Devices already paired stay paired.
- **Everything syncs, not just chats.** Chats and projects now bring their files, and providers with their API keys, memories, skills, plugins, custom instructions and agent settings sync too. Subscriptions and plugin accounts are still signed in on each device. An icon turns while something is syncing.
- **No more duplicate chats.** When a chat got messages on two devices while they were apart, they become versions you switch between with the arrows: of the message if you wrote different ones, of the reply if you wrote the same one.
- **Stop syncing one chat** from its menu, and start again whenever you like. Both copies are joined. **Settings → Devices** has **Sync now** for everything at once, and **Sync automatically** whenever the devices can reach each other.
- **Paired devices are backends.** Choose a device in the model picker, with its own models, and the chat runs there from whichever device you write on. Questions and plans can be answered from either.
- **A project's folder is optional on a computer.** Leave it to Clanker and the project syncs, as on the phone. Pick a folder and the project stays on that computer: other devices use it there while they can reach it, and otherwise see its chats greyed out and read-only, as they last were.
- **Shared folders.** Under **Settings → Devices → Advanced**, a computer shares the folders paired devices may work in: from a chat running on that computer, the agent reads, writes and runs commands in them. Chats on the computer itself need no sharing.
- **Stay reachable in background** (off by default) lets other devices sync with a phone and use it while Clanker is closed.

## Notifications
- **Settings → General → Notifications** turns reply announcements off everywhere: the phone's notifications and the desktop app's Windows notifications alike.

## Scripts
- **Scripts name their inputs.** `run_python` and `run_javascript` take `input_files` — just the workspace files the script reads, or `[]` for none — instead of copying the whole workspace in. Sequential background JavaScript jobs reuse the files that haven't changed, and a run's timeout now covers the worker starting up too.
- **Canvas frames save directly**: `await fs.writeCanvas("frame.png", canvas)` encodes an OffscreenCanvas as a PNG in the workspace instead of moving raw pixels out.
- **Python imports find their packages across files**: a package imported by a workspace `.py` your script loads installs itself, and a missing package now says to pass it in `packages`.
- **check_page takes a size** (default 400 × 760), so a page is tested at the shape it will actually be seen in.
- **search_files accepts a file**, searching that one file alone.
- The script runtime restarts itself when Android stops its WebView — usually for memory — instead of failing every script run until restart.

---

# Clanker 1.3.0-beta.14

## A workbench per chat
- **Every chat keeps its own workbench.** Which tabs are open, how they're sized and whether the panel is showing belong to the chat you're in, and come back exactly as you left them. The panel hides itself when no chat or project is open, and each pane's **+** opens an empty tab to choose from.
- **Pin a tab to every chat.** A pinned tab follows you into all chats, keeps its size and place, and remembers the chat it came from — unpin it in another chat and it goes home. Another chat's Files tab can be pinned, so two chats' folders can sit side by side. Unsaved edits in a file tab survive switching chats, and attaching to a running terminal no longer types a stray code into the shell (PowerShell used to beep).

## Mention files from other chats
- **@ now reaches other chats and the Library.** Mention a file or folder in another chat's workspace as **@chat-name/path**, or one the Library saved as **@library/chat-name/path** — the Library's files are listed grouped by the chat they came from. The **Mention** button on a Files row drops the path in for you, and Tab or a row's arrow walks into folders, chats and the Library.
- **Files from elsewhere are read-only.** A chat can read, list and search anything you mention from another chat, but writes and shell commands stay inside its own workspace.

## Desktop
- **The mouse wheel works the normal way in desktop chats.** The chat no longer scrolls upside down: the wheel, the scrollbar and two-finger swipes move the way the page looks, and pages embedded in a chat — widgets, previews, cards — scroll themselves first and hand the rest to the chat.
- **Pick the model before the chat starts.** On a project screen, the composer shows a model pill naming the model that will answer, and opens the picker, just like in a chat.
- **Bold and italic written as HTML tags** (`<b>`, `<strong>`, `<i>`, `<em>`) in a reply now render as bold and italic instead of showing the tags.
- Widgets sit better in the wider desktop window: cards get more room to breathe, and a single card no longer doubles its margins.

---

# Clanker 1.3.0-beta.13

## Clanker on Windows
- **There's a desktop app now.** The same Clanker on your PC: the same chats, models and settings in a real window, with an icon rail for Chats, Library, Plugins & skills, Usage and Settings. New chats open with the composer mid-window and a couple of starter prompts; chats sit in a sidebar under Projects, Pinned and Recents; replies stay in a comfortable reading column. Closing the window keeps Clanker in the tray so paired devices can still reach the computer. It needs the WebView2 runtime, which Windows 11 already has. Local (on-device) models and push notifications aren't on desktop yet.
- **A workbench beside the chat** (**Ctrl+Alt+B**): **Files** for the folder of what's on screen, with text editing, conflict notices and live HTML preview; **Browser** — any site, signed in as you, so links and pages from the chat open right there; **Terminal** — real PowerShell, cmd or bash tabs that start in the chat's folder and keep running while you hide them (**Ctrl+\`** for a new one).
- **Projects are real folders.** Starting a project picks a folder; the chats' files move into it, shell commands start in it, and Files shows it. Deleting a project never deletes your folder.
- **It behaves like a desktop app**: dialogs open as centred cards instead of full-screen sheets, the composer's model pill opens models and reasoning effort in one card, the @-menu works with the arrow keys, and the mouse wheel scrolls the chat the right way (and tables and code sideways) again.

## Paired computers
- **Settings → Devices** pairs your phone and computers. A computer opts in ("Let paired devices use this computer"), shares the folders you pick, and hands out a one-use QR code or link that's valid for 30 minutes. Each paired device gets a permission: **Read only**, **Ask first** or **Full access**.
- **The agent works across your computers.** Paths written `pc:C:/notes.txt` work in the file tools, shell commands can run on a paired machine, and a new **transfer_file** tool copies between any two places. Read-only devices refuse writes; "Ask first" asks you before each change, with an option to allow the rest of the chat.
- **Sync chats** (opt-in per device): chats, attachments and projects move between paired devices peer-to-peer — no cloud. A conflict keeps both copies; a deletion propagates unless you edited that chat meanwhile.
- **Run replies on another computer**: a chat menu's **Run on…** hands the reply to a paired computer, which writes it with its own models, keys, files and tools while this device shows it arriving live. Works from the phone.

## Better replies
- **Working notes.** Step-by-step chatter ("let me check the config first…") is wrapped in notes that fold away with the tool steps and show dimmed only when you expand them — the reply itself is just the answer. Notification previews skip the notes.
- **The model can test its own pages** with the new **check_page** tool (on the phone, with the Script runtime on): it runs its HTML page or game in a hidden phone-sized web view, taps and types in it, and reads back errors, console output and screenshots — so interactive things arrive working.
- **@ now covers plugins and skills**, which used to live under **/**. **/** is for commands only, and picking a command always puts it at the start of the message. Messages that still use the old `/skillname` or `/pluginname` form no longer resolve — mention them with `@name` instead.
- Multi-step replies keep their thinking between tool calls on OpenAI-compatible and Ollama endpoints, so each step no longer starts its reasoning from scratch.

---

# Clanker 1.3.0-beta.12

- **Interactive widgets in replies.** A model can now build a small live page right in the chat: a mock-exam answer sheet whose **Submit for marking** button sends your answers back for marking, a revision checklist that remembers what you ticked, a concept you can manipulate — a threshold slider, a confusion matrix, a draggable diagram. Widgets match the app's colours and theme, typeset maths, and keep their state across restarts. They're sandboxed: they load scripts only from well-known CDNs, and can send a message or copy text only right after you tap something in them.
- **Quizzes are built for what you ask.** Instead of one fixed quiz card, the model designs each quiz as a widget: a quick practice round that marks each answer as you pick it, or a full mock exam with sections, marks per question, a progress bar, page tabs and a review page showing what's still unanswered before you **Submit for marking**. The marked paper comes back with your score, a breakdown by section and a model solution for every mark you lost. Quizzes already in your chats still work.
- **Connected apps stop crowding the chat.** A connected app's MCP tools are no longer sent with every message: the model looks them up in a catalog and loads only the ones it needs, so an app with dozens of tools no longer eats tens of thousands of tokens before you've typed a word. The tool rows show the tool that actually ran.
- **Text selection is on by default** now (Settings → Appearance still turns it off). And after a hold selects a word, the selection follows your finger only once you clearly drag: a finger that slips while holding keeps just the word. Scrolling the chat no longer selects the text your finger started on.
- **Send and Continue show a spinner** the moment you tap, so the app never looks stuck while a reply starts.

---

# Clanker 1.3.0-beta.11

- **Settings → Appearance** has a **Text selection** toggle (off by default). Off, holding a message copies it whole, as before. On, holding selects chat text across paragraphs, code and lists, with **Ask Clanker** beside Copy.
- Sideways scrolling finally beats the drawer: while a finger is on a code block, a table or the composer's attachments, a horizontal swipe scrolls the content instead of opening the sidebar.

---

# Clanker 1.3.0-beta.10

- **Fetch models** opens a picker with all new models selected. Choose individual models or toggle the whole list before adding them. Existing models keep their settings.
- Expand any model in **Settings → Providers** to edit its context budget, maximum output tokens, input types, and reasoning levels. Reasoning levels can each send a custom API value.
- **Settings → General → Custom instructions** lets you set defaults for how models respond. Edits apply to the next reply in Clanker chats. Remote chats keep the instructions they start with.
- A blue dot in the sidebar marks chats where a reply finished while you were away. It clears when you return to the chat.

---

# Clanker 1.3.0-beta.9

- Study quizzes can include open-ended questions. Tap **Submit** to have the chat’s Clanker model mark a written answer and suggest an answer if it’s incorrect. **See results** appears once every question has been answered and graded.
- Reply text and inline visuals now **stay visible when "Worked for…" is collapsed**: only the tool steps tuck away. If the agent reads a workspace image without embedding it in the reply, a preview shows where it read it, and files the agent hands over open from below the reply.
- The composer **slides out of the way** instead of vanishing when Find in Chat, a dialog or any other text field takes the keyboard, and the conversation expands into the space it gives up. Expanding and collapsing the box is snappier.

---

# Clanker 1.3.0-beta.8

## Reinstall once: a new signing key
- Clanker is now signed with its own release key instead of the shared development key, so nobody else can publish an update that installs over it. Because the key changed, this version can't install over an earlier one: **uninstall Clanker first**, then install this version. Uninstalling removes your chats, API keys and sign-ins.
- In-app updates now pick the download built for your phone's processor, so they're about half the size. Before installing, the app checks that a download is signed with the same key as the app you have, and refuses anything else.

## Remote backends: update the bridge
- The phone no longer sends your bridge token over the network. It signs each request with the token, and the bridge signs its replies, so a stale address or someone on the same Wi-Fi can't pick up the token or pose as your PC. Pairing is unchanged.
- **Update the bridge on each PC**: dsh-clanker-bridge 0.6.0 for Harness Desktop, hermes-clanker-bridge 0.2.0 for Hermes, or a restart for a bridge run from this repo. Older bridges show "Update the bridge" in this version, while the new bridges still work with older Clanker versions.
- The Harness plugin now works with every Harness Desktop 0.2 release (0.2.2 and later had been skipping it), and the Hermes plugin adapts to whatever the running Hermes offers rather than to one version.
- An idle remote chat no longer rewrites the chat every 750 ms while waiting. On the PC, the bridge saves less often while a reply streams, prunes turns older than 30 days and stops re-reading unchanged workspace files.

## Faster to open, smoother to use
- **Launch reads a small index instead of every chat.** A chat's messages load the first time you open it, so startup no longer slows down as your history grows. Sidebar search reads other chats in the background, and title matches appear at once.
- While a reply streams, only that reply is saved, not the whole chat. A reply cut off when the app closes still resumes on the next launch.
- **Typing no longer re-renders every message** in a long chat.
- Streaming does less work per update: long thoughts, maths, tool calls with large arguments, step lists and sources all update only what changed.
- File names in replies are checked against a cached list of the workspace instead of the file system each time. Find in chat and the usage heatmap reuse earlier work.
- Diagrams are drawn once by one shared renderer and cached, instead of each loading its own copy of Mermaid.
- Code highlighting and study cards load the first time they're needed.

## Safer by default
- Sign-ins use a secure random source for their codes and reject a return link that doesn't carry the expected state.
- When two parts of the app refresh the same plugin's token at once, the second one now reuses the refreshed token instead of failing.
- MCP sign-in only follows https addresses that belong to the server you're connecting to.
- Extra endpoint headers and plugin client secrets moved from plain settings files to the device keychain. This happens automatically on first launch.
- Scripts run in a separate runtime for each chat, so one chat's script can't see another chat's files.
- Documents, EPUBs and skill archives that would expand to an unreasonable size are refused instead of freezing the app.
- Stopping or timing out a shell command now also stops the processes it started. Typing on your behalf through phone control puts your clipboard back afterwards.
- Saving is reliable again: since Expo SDK 58, a write could finish out of order or fail silently. A chat file that can't be read is now kept aside instead of being written over.

---

# Clanker 1.3.0-beta.7

## Plan mode, the way Claude Code does it
- **/plan** now puts the chat in **plan mode** and keeps it there: replies research only (read, search, browse, ask you questions), anything that changes files, runs code, acts in apps or saves memories is refused, and a **Plan mode** chip above the box says so. `/plan <task>` starts planning that task; `/plan exit` or the chip's ✕ leaves.
- When the model has a plan it submits it with a new **exit_plan_mode** tool, which shows the plan in a card with two buttons: **Accept plan** or **Keep planning** (with a box for what to change, or just type a message). Accepting ends plan mode and **turns the plan into a goal**, so the work starts and keeps going; asking for changes sends your feedback back and the model submits a revised plan.

## Goals, developed
- Goals show above the box as a chip with the turns used (`3/20`), an **edit** button, a **pause/resume** button and a ✕. Tap it for a goal sheet showing the goal, turns used, who set it and the approved plan behind it, where you can edit, pause, resume or clear it. `/goal pause`, `/goal resume` and `/goal clear` do the same, and `/goal` alone shows how it's going.
- A goal **pauses itself** (and says why) when it reaches its limit of automatic turns, after replies with no tool calls in a row (the model is likely done or waiting on you), or when you stop a reply; your next message picks it back up. Set the **turn limit** in Settings → Tools.
- **Models can manage goals themselves**: new tools to start, edit, delete and finish goals, each with its own switch in Settings → Tools → Goals. Goals started by a model, by a plan or by you are told apart.

## Todo lists
- A new **todo_write** tool lets models keep a checklist for longer tasks. It shows above the box as a `2/5` chip with the current step; tap it for the full list, with done items struck through. Models are told the list's state through context notes, so prompts still cache.

## Smoother long chats and streaming
- Chats are now saved **one file per chat**, and only chats that changed are written, so saving while a reply streams no longer re-saves every chat on your phone. Your existing chats move over the first time anything is saved; a damaged file now loses only that one chat.
- A streaming reply updates the screen once per batch of tokens instead of up to three times, and replies that have worked for a long time no longer recompute every step, thought and site on each token.
- The fade-in of new words steps 30 times a second instead of 60, and long code blocks skip it.
- Fewer messages stay rendered off screen, and only the ones on screen glide as a reply wraps to a new line.
- The context meter no longer re-measures every tool call in the chat each second.

## Replies pick up after the app closes
- A reply that was still being written when the app was closed (or killed by your phone) now **carries on by itself** the next time you open Clanker, in place and with the chat's own model, as if you'd tapped Continue. Messages you queued behind it go out once it's done, and an active goal keeps going.
- If the app closes again before that reply finishes, it waits for you to tap Continue instead of starting over at every launch, so a reply that crashes the app can't keep crashing it.

## /compact
- **/compact** has the chat's model write a detailed summary of the conversation so far, which then **takes the place of that history** for the model, freeing up context while keeping what matters: your requests and instructions, files touched, decisions, errors and where the work stands. `/compact <focus>` tells it what to keep in most detail.
- A **Compacting** chip above the box shows while it works (✕ cancels it); messages you send meanwhile wait and go out once it's done. Your messages stay on screen, and a **Compacted · 48K → 2.1K tokens** line marks the spot; tap it to read the summary. Models can still search and restore the original messages.

## Study: quizzes, flashcards, slides, diagrams and circuits
- A new built-in **Study** plugin (Plugins → Learning, no account needed). Once added, **every chat** can draw interactive study material and diagrams right in replies:
  - **Quizzes**, one question at a time: pick an answer and it turns green or red with an explanation for each option, with a **hint** button, copy, and a final score. **Review mistakes** sends your wrong answers back to the chat to go through, or ask for a harder quiz.
  - **Flashcards**: tap to flip, sort into **Got it** and **Still learning**, shuffle, then practise the ones you missed or get quizzed on them.
  - **Slides**: a deck you page through in the chat, with speaker notes, and a button to turn it into a PowerPoint file.
  - **Diagrams**: flowcharts, sequence, state, class and ER diagrams, mind maps, timelines and more, drawn with Mermaid. Tap one to open it full screen and pinch to zoom.
  - **Circuits**: electrical schematics (resistors, capacitors, inductors, sources, diodes and LEDs, switches, lamps, meters, ground) and **logic-gate** diagrams, drawn by the app so they work offline.
- **/study** turns on **study mode** for a chat, shown by a chip above the box; `/study off` or the chip's ✕ ends it. It only changes how the model teaches: it guides you to answers instead of handing them over, teaches step by step, tests you one question at a time, helps you find your own mistakes and adapts to how you are doing. Diagrams and the rest work without it.

## Under the hood
- Plan mode, goals and todo lists are reported to the model in the per-step context note only when they change, and the system prompt only names the tools that are turned on.

---

# Clanker 1.3.0-beta.6

## Plugins: connect your apps and services
- A new **Plugins** page in the sidebar lists **40 apps** — Google Drive, Docs, Sheets, Gmail, Calendar, Microsoft 365, Notion, Linear, GitHub and more — with an Installed strip, Popular and New sections, search, categories, and a detail page with example prompts and a **Try in chat** button.
- Signing in happens in your real browser. Most apps connect through their MCP servers with **one tap**: Clanker discovers the server's sign-in, registers itself, and turns its tools into agent tools. Google, Microsoft, Dropbox and Spotify use OAuth, GitHub uses the device flow, and a few take a pasted token.
- Tools that **change** things stay off until you turn on **Allow changes** for that plugin.

## Skills, including self-improving ones
- A **Skills** tab lists your skills with switches to offer them to models, a page per skill (instructions, files, source, delete, update from source) and an editor for writing or changing one.
- Install skills in the SKILL.md format from a **GitHub repository or folder** (pick from collections like anthropics/skills), a link to a `.zip`, `.skill` or `SKILL.md`, or a file on your phone. Chats with tools list their skills and load one on demand with **skill_view**; the list is fixed per chat, so prompts still cache.
- **Self-improving skills**, after Hermes Agent: models get a skill tool to create, patch and extend skills as they work, and after a heavy reply a background review saves or fixes a skill when the task taught something reusable — noted under the reply. Can be turned off, and given its own model, in Settings → Agent.

## A Library of your files
- A **Library** in the sidebar lists every file you've attached and every file an agent made for you, across chats: grid or list, **Suggested / Favorites / All** tabs, search, type and ownership filters, multi-select, and a **Deleted** view to restore or purge.
- Tapping a file opens a preview — images, pages, code, Markdown, documents — with a box to ask about it in a new chat; holding one offers save, chat about it, share, favorite and delete.
- Agents hand finished files over with a new **present_files** tool, so helper scripts and checks stay out of your Library, and **web pages render live and usable** in chats — under the reply, where it embeds them, and as small live thumbnails in the Library.

## Google Antigravity as a subscription
- Sign in with your **Google account** in Settings → Subscriptions to chat with **Antigravity's Gemini models** through your subscription — in-app and on remote backends.
- Per-effort model variants collapse into **one model with effort levels**, and the model's **thoughts stream** live as it works.

## Edit messages and branch chats
- Editing a message or regenerating a reply now starts a **new version** of the chat from that point and keeps the old one; a "1/2" switcher on the message flips between versions.
- Any earlier reply can be **branched into a new chat**, which copies its attachments and workspace, is named "(branched)", and opens with your next prompt in the box to edit.

## Chat menu and find in chat
- The header's new-chat button becomes a **menu**: new chat, **share** (as a Markdown file), pin, add to project, uploaded files, **find in chat**, archive and delete. Find highlights the matching words in messages, replies and their code blocks, and steps through matching messages.
- The composer hides while finding in chat or typing in a text dialog, so the keyboard no longer lifts it over the dialog's backdrop.

## Answer now
- While a reply is thinking or working through tools, an **Answer now** button appears: tap it to stop the work and get a real answer from what it has found so far.

## Smaller things
- Start a new chat by **pulling up past the end** of a finished one: a ring fills as you drag, turns into a new-chat button, and the chat fades out into a fresh one with the keyboard up.
- **Memory saving is more reliable**: memory changes stay visible after history is compressed, the after-reply pass gets the previous message for context with tighter rules and per-pass caps, and runs with thinking on; pick the **model that saves memories** in Settings.
- Hyphenated model versions now read with dots (Claude Opus 5.5, Llama 3.1), and OSS stays uppercase.
- Clanker now has a **homepage, privacy policy and terms** on GitHub Pages.

---

# Clanker 1.3.0-beta.5

## Run models on your phone (experimental)
- A new **Local** provider in **Settings → Providers** runs **GGUF models on the phone itself** through llama.cpp — no server, no API key, and it keeps working offline.
- **Browse Hugging Face from the app**: search repos, filter and sort them, and pick a quantization. Split models are grouped into one, auxiliary files are skipped, and a **vision projector** can be downloaded alongside image-capable models.
- Clanker **checks free storage before downloading** and warns when a model plus its cache would be larger than — or uncomfortably close to — your phone's RAM. Downloads show progress and can be **paused and resumed, even across restarts**; an optional Hugging Face token unlocks gated repos.
- On-device models stream their replies and support **thinking, images and tool calls** (tools are off by default — the tool prompt is slow on a phone). Each model gets a **context length** slider and a **KV cache type** (F16/Q8_0/Q4_0) with a memory estimate read from the model file; one model loads at a time and requests queue behind it.
- Chats show **Loading model… N%** and **Reading prompt** while a local model warms up.

## See what you've been spending
- A new **Usage** page in the sidebar: a **year of daily activity** as a heatmap, **token totals** with the input/output split, and stats for **chats, requests, active days and cache-hit rate** over Today / 7D / 30D / 90D / All.
- A **Daily tokens** trend stacked per model — tap a day for its breakdown — and a **Breakdown by models or providers** shown as a share bar and list.
- A compact **activity calendar** now greets you on the new chat screen and opens Usage when tapped; turn it off in Settings → Appearance.

## Fixes
- The effort slider's glow is no longer cut off along its bottom edge while the keyboard is open.

---

# Clanker 1.3.0-beta.4

## Subscription usage at a glance
- The usage badge left the chat header — a **5-hour usage bar** now sits beside the attach button while the composer is expanded; tap it for a card with every limit, its reset times and a refresh button.
- The model picker shows each subscription's **plan badge** and a refresh button beside its name, **compact usage bars** instead of usage chips, and account chips carrying their 5-hour usage.
- The context meter moved left of the effort gauge, and toolbar icons are evenly spaced.

## Pick a model for background tasks
- **Generate titles** and **Suggested prompts** open their own screen in Settings where you can **assign a dedicated model** to each — a small, fast model is usually plenty — instead of always borrowing the chat's model.

## Reply detail
- A new **Reply detail** control in Settings → Appearance sets how much of the model's work shows: **Compact** — just "Working for…", tap for the steps; **Normal** — that plus the current step; **Detailed** — every step, folded away once the answer comes; **Verbose** — every step and thought, open until you fold it. Defaults to Normal.

## Settings, reorganized
- Settings is now one row per category — General, Appearance, Agent, Providers, Updates — each opening its own screen, with the row telling you what's currently set (theme, tools on, connected providers, update status).

## Smoother streaming and a livelier effort slider
- Replies **fade in token by token**, and the chat **glides upward as lines wrap** instead of jumping a frame at a time while streaming.
- The effort slider **charges up** past the everyday levels: past high, the fill turns from blue into a starry violet that streams and glows as you drag; the effort gauge matches its colours.

---

# Clanker 1.3.0-beta.3

## Fixes
- **Claude subscription chats support newer models**: Clanker refreshes its Claude Code compatibility version and retries once if Anthropic reports that a model requires a newer client.
- **Fixed an Android crash caused by malformed cookies**: provider, remote backend, and web tool requests no longer use Android's shared cookie jar.

---

# Clanker 1.3.0-beta.2

## Fixes
- **Attachment and context menus now respond reliably on Samsung and foldable devices**: moved the composer's attach menu (Camera, Photos, Files) and context usage popover out of `OverKeyboardView` into an in-window root overlay, fixing unresponsive taps on devices where separate Android overlay windows break touch hit-testing (such as Samsung Galaxy Z Fold 5, both folded and unfolded) while still keeping the keyboard open.
- Dismisses open composer popovers cleanly when the keyboard hides or the screen folds/unfolds, and tears down the attach menu immediately before launching the system camera, photo gallery or file picker.

---

# Clanker 1.3.0-beta.1

## Use your ChatGPT or Claude subscription
- Connect a **ChatGPT (Codex — Plus, Pro or Team)** or **Claude (Pro or Max)** subscription in **Settings → Subscriptions** without an API key — sign in directly or import an existing `~/.codex/auth.json` or `~/.claude/.credentials.json` login. Tokens stay in the device keychain and refresh automatically.
- Add **multiple accounts** to a subscription and pick between **Auto balance** (routes to the account with the most remaining rolling-window quota, spreads traffic evenly and cools down rate-limited accounts) and **Manual** selection.
- Live **usage cards** show remaining rolling-window capacity per account in Settings.

## Highlight and ask Clanker
- Select text smoothly **across paragraphs, lists and code blocks** in one stretch with native handles (Android; adds the `clanker-selection` native module, so it needs a new app build).
- Tap **Ask Clanker** beside Copy in the selection menu to attach the excerpt above the composer — it sends as a markdown quote with your next message, including queued and steered follow-ups.

## Clarification questions
- The built-in agent can pause mid-turn with an inline **question card** when a request needs a decision or clarification — single-choice, multi-select or open-ended. Tap an option, type your own answer in the card or straight in the composer, or skip; Clanker sends a notification if it's waiting on you while in the background.

## Continue interrupted replies
- When a reply is stopped manually, hits the tool-call round limit or fails with an error, the empty composer shows a **Continue** button (play icon) that resumes the reply in place without adding a filler user message or losing prior thoughts, tool calls and text.

## Remote backends and fixes
- Remote backend model lists are now **grouped by provider** in the model picker and backend editor, with provider-level hiding alongside per-model hiding.
- Fixed inverted chat scrolling bugs: no more jumping or drift while streaming or scrolled up, smoother nested scrolling inside long thoughts and tool outputs, chunked layout for long reasoning traces, and deferred storage writes during scrolling.

---

# Clanker 1.2.0

Everything from the four 1.2.0 betas, now stable.

## Chat with the agent on your computer
- Add a **Hermes** or **DeepSeek Harness** running on another computer as a named **remote backend**, picked before the first message and locked to that chat: the agent works there while the phone follows — progress, approvals, its questions, cancellation — and follow-ups queue. Remote chats use the agent's own memory and history, so regeneration and local helper requests are off.
- **Pair by QR code**: a bridge writes a private `pairing.html` whose code carries its addresses, token and identity, and **Scan QR code** in the backend editor fills it all in and tests the connection; rescanning a paired bridge's code updates that backend, keeping its chats, efforts and hidden models. Install the [hermes-clanker-bridge](https://github.com/danielyongzx1/hermes-clanker-bridge) plugin from Hermes's Plugins or the standalone [dsh-clanker-bridge](https://github.com/danielyongzx1/dsh-clanker-bridge) on Harness Desktop, and the pairing code shows itself. Pairing uses `expo-camera`, so it needs a new app build.
- **Switch a remote chat's model** from the chat title any time after it starts; the change applies from the next message. The eye button in the backend editor hides models from the picker, and the full model catalogue is searchable.
- Per-chat **reasoning effort** for both Hermes and Harness, and the existing meters — context usage, generation speed, cache hits — work on remote chats too.
- **Send your documents** to the remote agent and **download what it makes**, versioned, up to 20 MB per file; an open remote chat's title lists its remote files.
- Remote backends can carry several **LAN/VPN/HTTPS addresses**, probed with authenticated identity checks and safe failover; pick the backend from chips at the top of the model sheet, and manage them in their own Settings section with a dedicated editor — setup steps, a test button with a status card, a searchable default-model list.

## A new chat that starts itself
- A new chat's starter prompts are now **generated by your model**, not a fixed list, drawing on titles and excerpts from your five most recent chats — temporary and archived chats stay out of it, and project chats get starters about the project
- Tapping one drops the full prompt into the composer so you can edit before sending; the generation is a separate tool-free request to your own endpoint, and a failed or slow one just shows a retry row

## Math that renders
- TeX written as `$…$`, `$$…$$`, `\(…\)` or `\[…\]` is typeset instead of shown as source: display formulas set centered on their own line and scroll sideways when wider than the reply, inline ones sit on the sentence's baseline — rendered by MathJax, loaded the first time a reply contains math. A formula that can't be drawn shows its TeX, and one still streaming reads *Writing math…* rather than half-finished source.

## Files you can tap and recognize
- File names and paths a reply mentions — in prose, code spans or markdown links — resolve against the chat's workspace and **open with a tap**; a bare name given without its folder matches the newest file of that name.
- Chips and lists carry an **icon of the file's kind in its colour** — Word blue, Excel green, PowerPoint orange, PDF red, language logos for code — and images show a **thumbnail** of the picture itself instead of a paperclip.

## Models by name, not id
- A new **User-friendly model names** toggle in Settings, on by default, replaces provider labels and raw model ids with brand marks and tidy names — `llama-swap/qwen3.8-flash-next-mxfp4` reads as Qwen3.8 Flash Next MXFP4 under a Qwen mark — on the chat title, in the model sheet's rows and backend chips, under replies, and in the endpoints and backends lists; search still matches the raw id.
- The chat title's model selector is a single pill carrying the mark and name; a long name truncates with an ellipsis when a backend or memory icon makes it too wide.

## Smaller things and fixes
- Run in Expo Go without notifications crashing, and haptics stay silent on devices or builds without vibration instead of surfacing an error.
- On the project screen the composer no longer ends up partly under the keyboard in release builds.
- Tapping or holding selectable text in a reply no longer makes the chat jump somewhere else.
- Project and plugin links move to `danielyongzx1`; app updates are checked in both the new and the original Clanker repositories, taking the newest, so either account can publish.

---

# Clanker 1.1.2

## Updates, your way
- New **Include pre-releases** toggle in Settings → Updates: Clanker can offer beta builds, not just stable releases. Versions are now compared in proper semver order, so `1.2.0-beta.1` < `1.2.0-beta.2` < `1.2.0`
- New **Check on launch** toggle: turn off the once-a-day update probe if you'd rather only check by hand
- Flipping the pre-release toggle re-checks right away, so you're not waiting out the day for what it changes

---

# Clanker 1.1.1

## Fixes
- **Phone control now works while Clanker is in the background**: Android pauses the app's timers when you switch away, which stalled the agent mid-task in another app. It now keeps a background task alive for as long as a reply is using the phone, so the Stop overlay, waits and saves run to the end
- Phone screenshots are downsized to what the model can actually use, so looking at the screen is faster and cheaper
- **Scrolling inside replies is fixed**: dragging through a thought or tool output no longer sends the chat flying backwards at its edges — past the end, the drag now carries on into the chat the way you'd expect

---

# Clanker 1.1.0

## Clanker can use your phone
- New **phone tools**: Clanker opens apps, reads what's on screen, and taps, types, scrolls and swipes for you — filling a form or walking through another app while you watch
- Driven through an Android **accessibility service**: turn on Clanker phone control in Android's settings, then enable the tools in Settings → Tools
- The model works in small steps — open, look, act, check — and a **Stop** button stays on screen the whole time, so you can take the phone back at any moment

## Know when replies finish
- Clanker now **sends a notification when a reply finishes** while it's in the background — long agent tasks and phone control keep going after you switch away
- Tapping the notification opens that chat, even from another app or a cold start; failures are announced too, so nothing dies quietly while you're away
- Permission is asked for the first time a reply finishes, only if you've never answered, and one notification per chat replaces the last

## Updates without the browser
- Clanker checks GitHub once a day and offers to **download and install** new versions in-app (Android); watch progress in Settings → Updates, or trigger a check yourself

## Connecting
- Endpoints can list **alternative base URLs**: Clanker probes them and talks through whichever answers first — a LAN address at home, a public one elsewhere

## Smaller things
- Optional **decode speed** and **cache hit** stats under replies, averaged over the last 10 responses
- New **Generate titles** toggle in Settings
- Refreshed app icon and splash image

**Install:** download the APK below and open it. Phone control additionally needs the accessibility permission granted in Android settings.

---

# Clanker 1.0.0

The first release of Clanker: a chat app for Android that talks to your own AI endpoints instead of a single provider.

## Bring your own models
- Connect any **OpenAI-compatible** API (OpenAI, OpenRouter, LM Studio, Groq, ...), **Anthropic**, **Ollama** or **Google Gemini**
- Local servers on your network work too, including plain HTTP
- Switch models from any chat, with per-model effort levels for reasoning models
- API keys stay in the device keychain

## Chat
- Streaming replies with stop and regenerate
- Markdown with syntax-highlighted code and scrollable tables
- Image and file attachments for vision models
- Send while a reply is running: queue messages for later, or steer the reply mid-task
- Auto-generated titles, search, rename, pin, archive and delete
- Optional context meter, decode speed and cache-hit stats

## Agent tools
- A private workspace per chat for reading, writing and editing files
- Reads PDF, Word, Excel, PowerPoint, OpenDocument and EPUB files
- Runs **Python** (with pandas, matplotlib, python-docx and more) and **JavaScript** on the phone
- Runs shell commands with the phone's built-in utilities
- Web search (Firecrawl, DuckDuckGo, Exa, Brave, Tavily or SearXNG) and page reading
- Files the agent creates show up under its reply: tap to open, long-press to share

## Long chats
- Models compress their own history to stay inside the context window, and can restore it later
- Automatic compression when a chat nears its context budget, adjustable in Settings

## Memory and projects
- Clanker remembers facts about you across chats; view and edit them in Settings → Memory
- Temporary chats that don't use or save memories
- Projects group chats with a shared workspace, source files, instructions and optional project-only memory

## Install
Download `clanker-1.0.0.apk` below and open it. Android will ask you to allow installs from your browser or file manager the first time.
