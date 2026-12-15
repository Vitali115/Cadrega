/**
 * Where the call's pill sends the person: the call's chat, in front. Who answers depends on
 * the page: the app's own window selects it (App.tsx), a page of the native shell asks the
 * shell (`call.openChat`, surfaces/hooks.ts). Nothing else opens from a call: no panel, no tab.
 */
export interface CallNav {
  openChat(conversationId: string): void;
}
let nav: Partial<CallNav> = {};

export function setCallNav(next: Partial<CallNav>) {
  const before = nav;
  nav = { ...nav, ...next };
  return () => {
    nav = before;
  };
}
export const callNav: CallNav = {
  openChat: (conversationId) => nav.openChat?.(conversationId),
};
