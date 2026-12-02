import { supabase } from "./supabase";
// A Supabase Realtime "something changed" message for this restaurant (sent by a database trigger when an operation is
// saved). It only says when to pull; the pull stays the source of truth, and polling keeps running as the backup.
type Client = {
  channel: (name: string, opts: { config: { private: boolean } }) => Channel;
  removeChannel: (c: Channel) => unknown;
};
type Channel = {
  on: (type: "broadcast", filter: { event: string }, cb: () => void) => Channel;
  subscribe: (cb: (status: string) => void) => Channel;
};
// onLive(true) while the websocket is subscribed, false when it is not (dropped, refused, closed): the caller polls slowly or fast accordingly.
export function listenForNudges(
  restaurantId: string,
  onNudge: () => void,
  onLive: (live: boolean) => void,
  client: Client | null = supabase as unknown as Client | null,
) {
  if (!client) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A burst of operations (a whole order) is one pull.
  const channel = client
    .channel(`restaurant:${restaurantId}`, { config: { private: true } })
    .on("broadcast", { event: "sync" }, () => {
      clearTimeout(timer);
      timer = setTimeout(onNudge, 250);
    })
    .subscribe((status) => onLive(status === "SUBSCRIBED"));
  return () => {
    clearTimeout(timer);
    void client.removeChannel(channel);
  };
}
