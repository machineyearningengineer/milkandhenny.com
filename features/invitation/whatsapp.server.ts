/**
 * The group where news about the night goes. The link lets anyone in, so it stays out of the code
 * and out of the page until somebody has answered. Left unset, nothing mentions a group.
 */
export function whatsappGroupUrl(): string | undefined {
  const url = process.env.INVITATION_WHATSAPP_URL?.trim();
  return url && /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/.test(url) ? url : undefined;
}

/** A message to Abel that's already started, for somebody waiting he might not recognise. */
export function messageHostUrl(name: string): string | undefined {
  return hostChatUrl(`Hi, it's ${name}. I just RSVP'd to your birthday. We know each other from `);
}

/** A WhatsApp message to Abel with its first words written, from anybody holding a ticket. */
export function hostChatUrl(text: string): string | undefined {
  const number = process.env.INVITATION_HOST_WHATSAPP?.replace(/^\+/, "").trim();
  if (!number || !/^[1-9]\d{7,14}$/.test(number)) return undefined;
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}
