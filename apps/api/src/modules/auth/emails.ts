import type { Mail } from "../../lib/mailer.ts";

type Content = Omit<Mail, "to">;

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&#${String(char.charCodeAt(0))};`);

function compose(
  subject: string,
  { greet, lines, action }: { greet: string; lines: string[]; action?: { label: string; url: string } },
): Content {
  const [first = "", ...rest] = lines;
  const button = action
    ? `<p><a href="${escape(action.url)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#17171a;color:#fff;text-decoration:none">${escape(action.label)}</a></p>`
    : "";
  const html = [`<p>Hi ${escape(greet)},</p>`, `<p>${escape(first)}</p>`, button, ...rest.map((line) => `<p>${escape(line)}</p>`)];
  return {
    subject,
    text: [`Hi ${greet},`, first, ...(action ? [action.url] : []), ...rest].join("\n\n"),
    html: `<div style="font:15px/1.5 system-ui,sans-serif;color:#17171a">${html.join("")}</div>`,
  };
}

export const verifyEmail = (greet: string, url: string): Content =>
  compose("Confirm your email address", {
    greet,
    lines: [
      "Confirm that this is your address, and you can start to build with Forge.ai.",
      "The link works for 24 hours. If you did not sign up, you can ignore this email.",
    ],
    action: { label: "Confirm email", url },
  });

export const changeEmail = (greet: string, url: string): Content =>
  compose("Confirm your new email address", {
    greet,
    lines: [
      "Confirm that you want to use this address for your Forge.ai account.",
      "The link works for 24 hours. Until then, your old address stays. If you did not ask for this, you can ignore this email.",
    ],
    action: { label: "Use this address", url },
  });

export const resetPassword = (greet: string, url: string): Content =>
  compose("Reset your password", {
    greet,
    lines: [
      "Choose a new password for your Forge.ai account.",
      "The link works once, and for an hour. If you did not ask for this, you can ignore this email. Your password stays as it is.",
    ],
    action: { label: "Choose a password", url },
  });

export const passwordChanged = (greet: string): Content =>
  compose("Your password was changed", {
    greet,
    lines: [
      "The password of your Forge.ai account was just changed, and other devices were signed out.",
      "If this was not you, choose a new one now with “Forgot password?” on the sign-in page.",
    ],
  });

/** Goes to the old address. */
export const emailChanged = (greet: string, email: string): Content =>
  compose("Your email address was changed", {
    greet,
    lines: [
      `Your Forge.ai account now uses ${email}. This address no longer works for signing in.`,
      "If this was not you, reply to this email at once.",
    ],
  });
