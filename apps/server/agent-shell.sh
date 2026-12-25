# The Claude CLI reads this file before every shell command an agent runs (CLAUDE_ENV_FILE).
# The agent's shell on a Mac is zsh, and agents write bash: a command kept in a variable, a
# pattern that matches nothing, a word that starts with "=". zsh refuses all three, which cost
# more than 200 failed commands in three months. With these options it treats them as bash does.
[ -z "${ZSH_VERSION:-}" ] || setopt SH_WORD_SPLIT NO_NOMATCH NO_EQUALS
