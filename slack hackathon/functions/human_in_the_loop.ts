import { DefineFunction, Schema, SlackFunction } from "deno-slack-sdk/mod.ts";

type SlackAPIClient = {
  chat: {
    postEphemeral: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
    postMessage: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  };
  views: {
    open: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  };
};

const POST_ACTION_ID = "hitl_post_message";
const EDIT_ACTION_ID = "hitl_edit_message";
const EDIT_MODAL_CALLBACK = "hitl_edit_modal";

export const HumanInTheLoopFunctionDefinition = DefineFunction({
  callback_id: "human_in_the_loop",
  title: "Human-in-the-loop assistant",
  description: "Preview a message and send it to the selected channel",
  source_file: "functions/human_in_the_loop.ts",
  input_parameters: {
    properties: {
      draft: {
        type: Schema.types.string,
        description: "Message body",
      },
      channel_id: {
        type: Schema.slack.types.channel_id,
        description: "Channel to post the message",
      },
      user_id: {
        type: Schema.slack.types.user_id,
        description: "User who submitted the draft",
      },
    },
    required: ["draft", "channel_id", "user_id"],
  },
  output_parameters: {
    properties: {
      preview_text: { type: Schema.types.string },
    },
    required: ["preview_text"],
  },
});

type PreviewState = {
  draft_block?: {
    draft?: {
      value?: string;
    };
  };
  channel_block?: {
    channel?: {
      selected_conversation?: string;
      selected_channel?: string;
    };
  };
};

function buildPreviewBlocks(message: string, channelId: string) {
  return [
    {
      type: "header",
      text: { type: "plain_text", text: "Preview message" },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: message.length > 0 ? message : "(Empty message)",
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Channel: <#${channelId}>`,
        },
      ],
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: POST_ACTION_ID,
          style: "primary",
          text: { type: "plain_text", text: "Post" },
          value: JSON.stringify({ channel_id: channelId, message }),
        },
        {
          type: "button",
          action_id: EDIT_ACTION_ID,
          text: { type: "plain_text", text: "Back" },
          value: JSON.stringify({ channel_id: channelId, message }),
        },
      ],
    },
  ];
}

async function renderPreview(client: SlackAPIClient, channelId: string, userId: string, draft: string) {
  const messageText = draft.trim().length > 0 ? draft : "Empty message";

  const preview = await client.chat.postEphemeral({
    channel: channelId,
    user: userId,
    text: messageText,
    blocks: buildPreviewBlocks(messageText, channelId),
  });

  if (!preview.ok) {
    throw new Error(preview.error ?? "Failed to show preview");
  }

  return messageText;
}

const HumanInTheLoop = SlackFunction(HumanInTheLoopFunctionDefinition, async ({ inputs, client }) => {
  const draft = (inputs.draft as string) ?? "";
  const channelId = inputs.channel_id as string;
  const userId = inputs.user_id as string;

  const slackClient = client as unknown as SlackAPIClient;
  const previewText = await renderPreview(slackClient, channelId, userId, draft);

  return {
    outputs: {
      preview_text: previewText,
    },
  };
});

HumanInTheLoop.addBlockActionsHandler({ action_id: POST_ACTION_ID }, async ({ body, client }) => {
  const action = body.actions?.[0];
  if (!action?.value) return;

  try {
    const payload = JSON.parse(action.value) as { channel_id?: string; message?: string };
    const channelId = payload.channel_id ?? body.container?.channel_id;
    const messageText = payload.message ?? "";
    if (!channelId || messageText.length === 0) {
      throw new Error("Missing channel or message");
    }

    const postResult = await client.chat.postMessage({
      channel: channelId,
      text: messageText,
    });

    if (!postResult.ok) {
      throw new Error(postResult.error ?? "postMessage failed");
    }

    await client.chat.postEphemeral({
      channel: channelId,
      user: body.user.id,
      text: "Posted to channel ✅",
    });
  } catch (error) {
    console.error("hitl_post_message handler error", error);
    const fallbackChannel = body.channel?.id ?? body.container?.channel_id;
    if (fallbackChannel) {
      await client.chat.postEphemeral({
        channel: fallbackChannel,
        user: body.user.id,
        text: "Sorry, I couldn't post that. Please try again.",
      });
    }
  }
});

HumanInTheLoop.addBlockActionsHandler({ action_id: EDIT_ACTION_ID }, async ({ body, client }) => {
  const action = body.actions?.[0];
  if (!action?.value || !body.trigger_id) return;

  const payload = JSON.parse(action.value) as { channel_id?: string; message?: string };
  const channelId = payload.channel_id ?? body.container?.channel_id ?? "";
  const messageText = payload.message ?? "";

  await (client as SlackAPIClient).views.open({
    trigger_id: body.trigger_id,
    view: {
      type: "modal",
      callback_id: EDIT_MODAL_CALLBACK,
      private_metadata: JSON.stringify({ channel_id: channelId }),
      title: { type: "plain_text", text: "Edit message" },
      submit: { type: "plain_text", text: "Preview" },
      close: { type: "plain_text", text: "Cancel" },
      blocks: [
        {
          type: "input",
          block_id: "channel_block",
          element: {
            type: "channels_select",
            action_id: "channel",
            initial_channel: channelId,
          },
          label: { type: "plain_text", text: "Channel" },
        },
        {
          type: "input",
          block_id: "draft_block",
          element: {
            type: "plain_text_input",
            action_id: "draft",
            multiline: true,
            initial_value: messageText,
          },
          label: { type: "plain_text", text: "Message" },
        },
      ],
    },
  });
});

HumanInTheLoop.addViewSubmissionHandler(EDIT_MODAL_CALLBACK, async ({ view, body, client }) => {
  const state = view.state.values as PreviewState;
  const draft = state.draft_block?.draft?.value ?? "";
  const channelId =
    state.channel_block?.channel?.selected_conversation ||
    state.channel_block?.channel?.selected_channel ||
    JSON.parse(view.private_metadata || "{}").channel_id ||
    "";

  if (!channelId) {
    return {
      response_action: "errors",
      errors: {
        channel_block: "Pick a channel",
      },
    };
  }

  try {
    await renderPreview(client as unknown as SlackAPIClient, channelId, body.user.id, draft);
  } catch (error) {
    console.error("edit modal preview failed", error);
    return {
      response_action: "errors",
      errors: {
        draft_block: "Unable to show preview. Try again.",
      },
    };
  }

  return { response_action: "clear" };
});

export default HumanInTheLoop;
