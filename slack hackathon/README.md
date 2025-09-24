# Human-in-the-loop Slack App

A Slack CLI + Deno SDK project that lets you preview a message inside a modal and post it after
confirmation.

## Features

- Collects a channel + draft message in a modal.
- Updates the modal to show a preview with **Back** and **Post** controls.
- Posts the message to the chosen channel only after you confirm.

## Getting Started

1. Ensure the Slack CLI is installed and authenticated.
2. Run the app locally:
   ```bash
   slack run
   ```
3. Register the trigger:
   ```bash
   slack triggers create --trigger-def ./triggers/hitl_link.ts
   ```

## Workflow Overview

1. Launch the trigger and enter the message + target channel.
2. Submit to update the modal with a read-only preview (mock Salesforce insights appear
   automatically).
3. Optionally press **Analyse** for an additional AI-style summary, **Back** to continue editing, or
   **Post** to send the message.

## Extending Later

- Add AI rewriting or datastore lookups before rendering the preview.
- Introduce additional metadata fields or buttons (attachments, reference links, etc.).

## Development Tips

- Use `deno fmt` / `deno lint` before deploying.
- Deploy to Slack with:
  ```bash
  slack deploy
  slack triggers create --trigger-def ./triggers/hitl_link.ts
  ```
