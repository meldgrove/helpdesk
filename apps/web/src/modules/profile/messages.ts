import { defineMessages } from "@/i18n";

export const messages = defineMessages({
  en: {
    title: "My settings",
    freshLogin: "Verify your identity in a new tab, then return here and retry.",
    verify: "Verify identity",
    description: "Your account and how the helpdesk reaches you.",
    account: "Account",
    accountHint: "Ask your IT team to change your account details or Helpdesk role.",
    name: "Name",
    email: "Email",
    role: "Role",
    notifications: "Notifications",
    notifyQuestion: "How do you want to hear about tickets assigned to you and about replies and mentions?",
    notifyEmail: "Email",
    notifyEmailHint: "To {email}.",
    notifySlack: "Slack direct message",
    notifySlackHint: "From the helpdesk's Slack bot. Your Slack account must use the same email address.",
    slackUnavailable: "Slack isn't set up for the helpdesk yet.",
    slackFallback: "Slack isn't connected right now, so you get emails until it is.",
    requesterNote: "You get emails about your requests: when they're received, answered and done.",
  },
});
