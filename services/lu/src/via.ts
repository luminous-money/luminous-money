/** Lu's `X-Acting-Via` (attribution): its writes are Lu's, for the person, from this chat (and a
 * routine's run says which routine). The app reads it with `parseVia` (its shared/attribution). */
export const luVia = (chat: string, routine?: string | null) =>
  `lu;chat=${encodeURIComponent(chat)}${routine ? `;routine=${encodeURIComponent(routine)}` : ""}`;
