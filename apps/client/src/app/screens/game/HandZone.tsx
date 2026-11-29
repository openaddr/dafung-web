import type { ReactNode } from "react";
import { TESTIDS } from "./testids";

export function HandZone({ inert, children }: { inert: boolean; children: ReactNode }) {
  return (
    <div className="handzone" data-testid={TESTIDS.handZone} inert={inert}>
      <div className="match-hand-contents">{children}</div>
    </div>
  );
}
