// Undervisited Radar: rank the next Roblox breakout.
// Reads one snapshot of Roblox game records and writes {"ranked": [...]}.
// Node 22, standard library only, no network, fully deterministic.
//
// Model (see README.md for the reasoning): eligible games are those with
// visits < 25,000. Each game is scored on a spike-robust recent level plus
// a clipped nonzero-only log slope, with quality terms for favorites ratio
// and session length, an age bonus, and penalties for spiky or fading
// daily series. A week-kind detector built from established games
// (visits >= 25,000) decides how many picks to emit, and empties the list
// outright in a no-breakout week.
//
// v2: the slope of a launch (a game with very few nonzero daily values)
// is a 3-point regression and mostly noise, so it is capped at 0.15 when
// the game has <= 4 nonzero daily values. Launches can still rank high
// on level + quality, but a max-slope launch can no longer outrank a
// steady grower on slope alone.

import * as fs from "node:fs";
import * as path from "node:path";

interface Game {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

interface Scored {
  id: string;
  score: number;
}

const ELIGIBLE_VISITS = 25000;
const ESTABLISHED_VISITS = 25000;
const MAX_SLOPE = 0.3;
const LAUNCH_SLOPE_CAP = 0.15;
const LAUNCH_NONZERO_MAX = 4;
const EXCLUDED = -99;

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 1;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// Ordinary least-squares slope of log1p(x) against the index, over the
// nonzero values only (compressed indices 0..m-1). Returns 0 when there
// are fewer than three nonzero values, so a brand-new launch is ranked
// on its level and quality alone instead of on a jump artifact.
function nonzeroLogSlope(daily: number[]): number {
  const ys: number[] = [];
  for (const v of daily) {
    if (v > 0) ys.push(Math.log1p(v));
  }
  const n = ys.length;
  if (n < 3) return 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }
  if (den === 0) return 0;
  return num / den;
}

function scoreGame(g: Game): number {
  const daily = g.daily_visits;
  const last3 = daily.slice(-3);
  const last3Mean = last3.reduce((a, b) => a + b, 0) / Math.max(last3.length, 1);
  // Spike-robust level: mean of the two smaller of the last three days.
  const sortedLast3 = last3.slice().sort((a, b) => a - b);
  const base =
    sortedLast3.length >= 2
      ? (sortedLast3[0] + sortedLast3[1]) / 2
      : sortedLast3.length === 1
        ? sortedLast3[0]
        : 0;
  const maxDaily = daily.length > 0 ? Math.max.apply(null, daily) : 0;
  const lastDaily = daily.length > 0 ? daily[daily.length - 1] : 0;
  const spike3 = maxDaily / Math.max(last3Mean, 1);
  const fade = maxDaily > 0 ? lastDaily / maxDaily : 0;

  // Hard excludes: old games, single-day spikes, and faded series never
  // break out, so they are never emitted.
  if (g.days_since_release >= 90) return EXCLUDED;
  if (spike3 >= 2.5) return EXCLUDED;
  if (fade < 0.5) return EXCLUDED;

  const slope = nonzeroLogSlope(daily);
  let s = Math.min(Math.max(slope, 0), MAX_SLOPE);
  // Launches: a slope from <= 4 nonzero days is a 3-point regression and mostly
  // noise (a 0 -> nonzero jump, not sustained growth). Cap it so a max-slope
  // launch cannot outrank a steady grower on slope alone.
  const nonzeroCount = daily.filter((v) => v > 0).length;
  if (nonzeroCount <= LAUNCH_NONZERO_MAX) s = Math.min(s, LAUNCH_SLOPE_CAP);
  const fav = g.favorites / Math.max(g.visits, 1);
  const sess = g.avg_session_min;

  let score =
    Math.log1p(base) +
    10 * s +
    0.5 * Math.log(Math.max(fav, 0.005) / 0.05) +
    0.5 * Math.log(Math.max(sess, 2) / 12);
  if (g.days_since_release >= 14 && g.days_since_release < 90) score += 0.5;
  if (spike3 > 1.6) score -= 2.0;
  if (fade < 0.7) score -= 1.0;
  return score;
}

// Week-kind detector over established games: median of each game's
// second-week / first-week daily-visits ratio. The median (not the
// aggregate total) is what separates none / quiet / normal / viral weeks.
// Per spec §b, an established game whose first-week sum is 0 gets R = 1
// (flat, not a huge ratio from dividing by the 1 floor).
function detectKind(games: Game[]): string {
  const ratios: number[] = [];
  for (const g of games) {
    if (g.visits < ESTABLISHED_VISITS) continue;
    const daily = g.daily_visits;
    const first = daily.slice(0, 7).reduce((a, b) => a + b, 0);
    const second = daily.slice(-7).reduce((a, b) => a + b, 0);
    ratios.push(first === 0 ? 1 : second / first);
  }
  const m = median(ratios);
  if (m < 0.89) return "none";
  if (m < 0.985) return "quiet";
  if (m < 1.1) return "normal";
  return "viral";
}

function rank(snapshot: { games: Game[] }): string[] {
  const games = snapshot.games || [];
  const kind = detectKind(games);
  const kByKind: Record<string, number> = { none: 0, quiet: 3, normal: 5, viral: 10 };
  const k = kByKind[kind] ?? 5;
  if (k === 0) return [];
  const scored: Scored[] = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_VISITS) continue;
    const score = scoreGame(g);
    if (score === EXCLUDED) continue;
    scored.push({ id: g.id, score });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return scored.slice(0, k).map((entry) => entry.id);
}

function main(): void {
  const args = process.argv.slice(2);
  let inputText: string;
  let outputPath: string | null = null;

  if (args.length >= 2) {
    // Explicit input/output paths (grader harness style).
    inputText = fs.readFileSync(args[0], "utf8");
    outputPath = args[1];
  } else {
    // Kit layout: read the single *.in file under the input dir, answer
    // to <same id>.out in the output dir. Under the process driver the
    // mounts are stand-in directories named by these env vars; in the
    // docker sandbox they are the literal /input and /output.
    const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
    const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
    let inFiles: string[] = [];
    try {
      inFiles = fs
        .readdirSync(inputDir)
        .filter((name) => name.endsWith(".in"))
        .sort();
    } catch {
      inFiles = [];
    }
    if (inFiles.length > 0) {
      const inName = inFiles[0];
      inputText = fs.readFileSync(path.join(inputDir, inName), "utf8");
      const outName = inName.replace(/\.in$/, ".out");
      outputPath = path.join(outputDir, outName);
    } else {
      // Local-test fallback: snapshot JSON on stdin, answer on stdout.
      inputText = fs.readFileSync(0, "utf8");
      outputPath = null;
    }
  }

  const snapshot = JSON.parse(inputText) as { games: Game[] };
  const answer = JSON.stringify({ ranked: rank(snapshot) });
  if (outputPath !== null) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, answer + "\n", "utf8");
  } else {
    process.stdout.write(answer + "\n");
  }
}

main();
