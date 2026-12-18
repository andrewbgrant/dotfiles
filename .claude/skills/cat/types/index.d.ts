/** What the cat reacts to. Times are in milliseconds since the epoch, 0 for never. */
export type CatSignals = {
  isRunning: boolean;
  toolsRunning: number;
  lastTool: number;
  /** What it does while a tool runs, and since when. */
  work: CatMood;
  workSince: number;
  lastKey: number;
  /** The last thing that happened; the cat falls asleep two minutes after it. */
  lastActive: number;
  /** A short reaction that wins over everything else until it ends. */
  reaction: { mood: CatMood; until: number };
};

export type CatMood = "idle" | "watch" | "think" | "play" | "happy" | "petted" | "startled" | "grumpy" | "sleep" | "read" | "search" | "type";

declare module 'claude-code' {
  interface PluginState {
    cat: { signals: CatSignals; isHidden: boolean }
  }
}
