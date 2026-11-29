import { expect, it } from "bun:test";
import { withGlobal } from "@sinonjs/fake-timers";
import { setAudio } from "@app/fx/audio";
import { useFxStore } from "@app/fx/fxStore";
import { createEngineSink } from "@app/fx/sinks";
import { FX } from "@app/fx/timings";
import { recordAudio } from "../wiring/record-audio";

it("驻跸知会依序显示，每条出队时响一次门闩", () => {
  const clock = withGlobal(globalThis).install({
    toFake: ["setTimeout", "clearTimeout"],
  });
  const fx = useFxStore.getState();
  const sounds = recordAudio();
  const { showHaltBanner } = createEngineSink();
  const halt = {
    kind: "haltBanner",
    playerId: "mover",
    guohao: "魏",
    colorIndex: 0,
    cityName: "长安",
  } as const;
  try {
    showHaltBanner(halt);
    showHaltBanner({ ...halt, cityName: "洛阳" });
    showHaltBanner({ ...halt, cityName: "成都" });
    expect(useFxStore.getState().notice?.cityName).toBe("长安");
    expect(sounds).toEqual(["haltLatch"]);

    clock.tick(FX.haltBannerMs);
    expect(useFxStore.getState().notice?.cityName).toBe("洛阳");
    expect(sounds).toEqual(["haltLatch", "haltLatch"]);

    clock.tick(FX.haltBannerMs);
    expect(useFxStore.getState().notice?.cityName).toBe("成都");
    expect(sounds).toEqual(["haltLatch", "haltLatch", "haltLatch"]);

    clock.tick(FX.haltBannerMs);
    expect(useFxStore.getState().notice).toBeNull();
    expect(sounds).toHaveLength(3);
  } finally {
    fx.resetFx();
    setAudio(null);
    clock.uninstall();
  }
});
