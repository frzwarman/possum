import { describe, expect, it, vi } from "vitest";
import { listenForNudges } from "../../src/lib/nudge";

function fake() {
  const h: { broadcast?: () => void; status?: (s: string) => void } = {};
  const channel: any = {
    on: (_t: string, _f: unknown, cb: () => void) => {
      h.broadcast = cb;
      return channel;
    },
    subscribe: (cb: (s: string) => void) => {
      h.status = cb;
      return channel;
    },
  };
  const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() };
  return { h, client };
}
describe("listenForNudges", () => {
  it("joins the private channel of the restaurant", () => {
    const { client } = fake();
    listenForNudges(
      "r1",
      () => {},
      () => {},
      client,
    );
    expect(client.channel).toHaveBeenCalledWith("restaurant:r1", { config: { private: true } });
  });
  it("turns a burst of nudges into one pull", () => {
    vi.useFakeTimers();
    const { h, client } = fake(),
      pull = vi.fn();
    listenForNudges("r1", pull, () => {}, client);
    h.broadcast!();
    h.broadcast!();
    h.broadcast!();
    vi.advanceTimersByTime(300);
    expect(pull).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
  it("reports live only while subscribed, so polling speeds up again when the socket drops", () => {
    const { h, client } = fake(),
      live = vi.fn();
    listenForNudges("r1", () => {}, live, client);
    for (const s of ["SUBSCRIBED", "CHANNEL_ERROR", "SUBSCRIBED", "TIMED_OUT", "CLOSED"]) h.status!(s);
    expect(live.mock.calls.map((c) => c[0])).toEqual([true, false, true, false, false]);
  });
  it("stops listening and cancels a pending pull", () => {
    vi.useFakeTimers();
    const { h, client } = fake(),
      pull = vi.fn(),
      stop = listenForNudges("r1", pull, () => {}, client);
    h.broadcast!();
    stop();
    vi.advanceTimersByTime(300);
    expect(pull).not.toHaveBeenCalled();
    expect(client.removeChannel).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
  it("does nothing without a Supabase client (demo or unconfigured)", () => {
    expect(() =>
      listenForNudges(
        "r1",
        () => {},
        () => {},
        null,
      )(),
    ).not.toThrow();
  });
});
