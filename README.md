# Undervisited Radar: Rank the Next Roblox Breakout

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![owner](https://img.shields.io/badge/owner-xiaoqiops-green)](https://github.com/xiaoqiops/makefun-roblox-breakout)
[![repo](https://img.shields.io/badge/repo-makefun--roblox--breakout-lightgrey)](https://github.com/xiaoqiops/makefun-roblox-breakout)

An offline program that reads one snapshot of Roblox game records and ranks
the under-visited titles (under 25,000 total visits) most likely to pass
100,000 visits within the following 30 days.

Bounty: <https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4>

## What it does

- Scores every eligible game on a spike-robust recent level (mean of the two
  smaller of the last three daily visits) plus a clipped log slope computed
  over nonzero days only, with quality terms for favorites ratio and average
  session length, an age bonus for games 14–89 days old, and penalties for
  spiky or fading daily series.
- Hard-excludes games that never break out in practice: age 90 days or more,
  a max-to-recent-mean spike ratio of 2.5 or more, or a last-day-to-peak
  fade ratio below 0.5.
- Launch-slope cap (v2): a slope computed from 4 or fewer nonzero daily
  values is a 3-point regression and mostly noise (a 0 → nonzero jump, not
  sustained growth), so it is capped at 0.15 — a max-slope launch can no
  longer outrank a steady grower on slope alone, but launches can still
  rank high on level and quality.
- Detects the week kind from established games (25,000+ visits) via the
  median second-week / first-week daily-visits ratio, then emits a
  kind-sized shortlist: 0 picks in a no-breakout week, 3 in a quiet week,
  5 in a normal week, 10 in a viral week. Emitting a long list in a quiet
  week dilutes the score below the passing bar even with both breakouts
  ranked first, so list length is part of the model, not an afterthought.
- Deterministic: ties break by game id ascending; no randomness, no clock,
  no network, no dependencies — Node 22 standard library only.

## Usage

The kit runs the entry per case with the snapshot at `/input/<id>.in` and
expects the answer at `/output/<id>.out`. The program also accepts explicit
paths (`node main.ts <input> <output>`) and, as a local-test fallback,
reads the snapshot JSON from stdin and prints `{"ranked": [...]}` to stdout.

## Key findings behind the model

- Breakouts are not games already running at the daily rate needed to reach
  100k — their recent rate is typically only ~20% of it. They are games
  whose rate is *growing into* the bar, so ranking by recent rate or total
  visits selects single-day spikes that fade, not breakouts.
- The strongest single filter is the fade test: a real grower's peak is
  usually its last day, while a spike's peak sits days earlier and decays.
- New launches have too few nonzero days for a slope to mean anything, so
  they are ranked mostly on level and quality, with the slope contribution
  capped at 0.15.
