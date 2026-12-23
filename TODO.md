Make remote backend streaming faster.
Add MCP server support.
Add permissions for projects.
Allow community plugins.
Optimise chat loading.
Fix app freezing bug.
Clone agy swarm.
Reduce token usage.
Browser extension.
run_python can miss ordinary project files: in Deep-Learning-WIU, tracked `prototype/Daniel Expo/server.py` "exists in the workspace but was not found by the script". Probably the 60 MiB snapshot limit (not confirmed). Files the script names should be included first, and the error should say which limit left them out.
job_kill can report "hasn't ended yet: its processes may still be running" for a job that is stopping normally: seen with a Python server started by run_shell in the background, whose port was free when checked soon after. It should wait a little longer or report the final state.
