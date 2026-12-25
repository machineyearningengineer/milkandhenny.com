/**
 * The group where news about the night goes. The link lets anyone in, so it stays out of the code
 * and out of the page until somebody has answered. Left unset, nothing mentions a group.
 */
export function whatsappGroupUrl(): string | undefined {
  const url = process.env.INVITATION_WHATSAPP_URL?.trim();
  return url && /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/.test(url) ? url : undefined;
}
