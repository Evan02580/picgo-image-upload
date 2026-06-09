# PicGo Image Upload Skills

## Introduction

`picgo-image-upload` is an agent skill for uploading local images, clipboard images, and remote image URLs through an existing [PicGo](https://github.com/Molunerfinn/PicGo) configuration.

It returns Markdown image syntax that agents can insert into Markdown files, Obsidian notes, or image properties:

```markdown
![Alt text](https://image-host.example/image.png)
```

The skill uses the image host already configured in PicGo and does not manage image-host credentials.

## Installation

### Codex

Copy the skill into the Codex skills directory:

```bash
mkdir -p ~/.codex/skills
cp -R picgo-image-upload ~/.codex/skills/
```

The resulting path should be:

```text
~/.codex/skills/picgo-image-upload/
```

### Claude Code

Copy the skill into the Claude Code skills directory:

```bash
mkdir -p ~/.claude/skills
cp -R picgo-image-upload ~/.claude/skills/
```

The resulting path should be:

```text
~/.claude/skills/picgo-image-upload/
```

Start a new agent session after installation so the skill can be discovered.

## Before Use

Install and configure PicGo, select an image host, and enable PicGo Server. The default server address is:

```text
http://127.0.0.1:36677
```

For [Obsidian-related skills](https://github.com/kepano/obsidian-skills), add an instruction that requires the agent to invoke `picgo-image-upload` whenever a task explicitly asks it to insert, paste, add, or embed an image from a local file, the clipboard, a remote URL, or another tool's output.

The Obsidian skill should:

1. Upload the image before editing the note or property.
2. Insert the Markdown returned by `picgo-image-upload`.
3. Avoid writing local paths, temporary paths, or placeholder URLs.
4. Leave the insertion point unchanged if the upload fails.

Example synchronization instruction:

```markdown
When an image is explicitly required, invoke `picgo-image-upload` first. Wait for a successful upload, then insert the returned Markdown image syntax.
Do not copy the image into the vault unless the user explicitly requests a vault-local attachment.
```
