# Notes

Save, list, read and delete short notes from a conversation with Claude, Codex or ChatGPT. The plugin holds the address of the Notes connector and a skill that says when to use each tool. Reading never changes anything, and deleting asks the person first.

## Install

```sh
claude plugin marketplace add https://github.com/example/notes.git
claude plugin install notes@notes --scope user
```

## Data

The plugin sends note titles and bodies to your Notes account at notes.example.com. It stores nothing and holds no credentials.
