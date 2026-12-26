import type { SeatConfig } from "@dafung/core/engine/authority";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT, STANDARD_SEAT_COUNT } from "@dafung/core/engine/constants";
import { isSeatCount, parseDecimalInteger } from "@dafung/core/protocol/room-creation";
import { builtinMapCatalog, loadBuiltinMapById } from "./engine-helpers";

function parseSimArgs(
  argv: readonly string[],
  extraFlag: "--verbose" | "--json",
  maxPositionals: number,
) {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    if (arg !== "--map" && arg !== "--seats" && arg !== extraFlag)
      throw new Error(`未知旗标 ${arg}`);
    if (flags.has(arg)) throw new Error(`重复旗标 ${arg}`);
    if (arg === "--verbose") {
      flags.set(arg, "true");
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value === "" || value.startsWith("--"))
      throw new Error(`旗标 ${arg} 缺值`);
    flags.set(arg, value);
    i++;
  }
  if (positionals.length > maxPositionals)
    throw new Error(`多余的位置参数 ${positionals.slice(maxPositionals).join(" ")}`);
  return { positionals, flags };
}

export function parseSeatCountFlag(raw: string | undefined): number {
  const seatCount = raw === undefined ? STANDARD_SEAT_COUNT : parseDecimalInteger(raw, "--seats");
  if (!isSeatCount(seatCount))
    throw new Error(`--seats 必须为 ${MIN_SEAT_COUNT}–${MAX_SEAT_COUNT} 的整数，收到 ${seatCount}`);
  return seatCount;
}

function mapAndSeats(flags: ReadonlyMap<string, string>) {
  const seatCount = parseSeatCountFlag(flags.get("--seats"));
  const catalog = builtinMapCatalog();
  const requestedMap = flags.get("--map");
  const entry =
    requestedMap === undefined ? catalog[0] : catalog.find(({ id }) => id === requestedMap);
  if (entry === undefined) throw new Error(`未知地图 id:${requestedMap}`);
  const map = loadBuiltinMapById(entry.id);
  const seats: SeatConfig[] = Array.from({ length: seatCount }, (_, i) => ({
    name: `玩家 ${i + 1}`,
    isBot: true,
  }));
  return { map, mapId: entry.id, mapName: entry.name, seats };
}

export function parseBatchOptions(argv: readonly string[]) {
  const { positionals, flags } = parseSimArgs(argv, "--verbose", 2);
  const [countRaw, startSeedRaw] = positionals;
  const gameCount = countRaw === undefined ? 50 : parseDecimalInteger(countRaw, "局数");
  if (gameCount <= 0) throw new Error(`局数必须为正整数，收到 ${gameCount}`);
  const startSeed =
    startSeedRaw === undefined ? 1000 : parseDecimalInteger(startSeedRaw, "起始 seed");
  const lastSeed = startSeed + (gameCount - 1);
  if (!Number.isSafeInteger(lastSeed)) throw new Error("批量种子范围超出安全整数范围");
  return { ...mapAndSeats(flags), gameCount, startSeed, lastSeed, verbose: flags.has("--verbose") };
}

export function parseDigestOptions(argv: readonly string[]) {
  const { positionals, flags } = parseSimArgs(argv, "--json", 1);
  const [seedRaw] = positionals;
  if (seedRaw === undefined)
    throw new Error(
      "用法:bun scripts/sim-digest.ts <seed> [--map <id>] [--seats <人数>] [--json <path>]",
    );
  const seed = parseDecimalInteger(seedRaw, "seed");
  return { ...mapAndSeats(flags), seed, jsonOut: flags.get("--json") };
}
