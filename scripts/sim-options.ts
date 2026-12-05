import type { SeatConfig } from "@dafung/core/engine/authority";
import { MAX_SEAT_COUNT, MIN_SEAT_COUNT, STANDARD_SEAT_COUNT } from "@dafung/core/engine/constants";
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

function intValue(raw: string, label: string): number {
  if (!/^-?\d+$/.test(raw)) throw new Error(`${label} 必须为整数，收到 ${raw}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${label} 超出安全整数范围，收到 ${raw}`);
  return value;
}

function mapAndSeats(flags: ReadonlyMap<string, string>) {
  const seatsRaw = flags.get("--seats");
  const seatCount = seatsRaw === undefined ? STANDARD_SEAT_COUNT : intValue(seatsRaw, "--seats");
  if (seatCount < MIN_SEAT_COUNT || seatCount > MAX_SEAT_COUNT)
    throw new Error(`--seats 必须为 ${MIN_SEAT_COUNT}–${MAX_SEAT_COUNT} 的整数，收到 ${seatCount}`);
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
  const gameCount = countRaw === undefined ? 50 : intValue(countRaw, "局数");
  if (gameCount <= 0) throw new Error(`局数必须为正整数，收到 ${gameCount}`);
  const startSeed = startSeedRaw === undefined ? 1000 : intValue(startSeedRaw, "起始 seed");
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
  const seed = intValue(seedRaw, "seed");
  return { ...mapAndSeats(flags), seed, jsonOut: flags.get("--json") };
}
