"use client";

import { Household } from "@/lib/accounts";
import { STATE_TAX, StateCode } from "@/lib/tax/state";
import { ESTATE_RULES } from "@/lib/tax/estate";
import { Choices } from "./PlanQuestions";

/** The states offered in Setup. The engine knows every state's rules
 *  (lib/tax/state, checked by _audit_states); add a code here to offer it. */
const OFFERED: StateCode[] = ["IL"];

/** Where you live, for state income tax and estate tax. */
export function StateQuestion({ household: h, onChange }: { household: Household; onChange: (p: Partial<Household>) => void }) {
  return (
    <>
      <Choices
        label="State you live in"
        value={h.state}
        options={[...OFFERED.map((s) => ({ v: s, text: STATE_TAX[s].name })), { v: "none" as StateCode, text: "Leave state tax out" }]}
        onPick={(v) => onChange({ state: v, localTaxRate: undefined })}
      />
      {h.state && (
        <p className="mt-2 text-[12px] leading-snug text-foreground/70">
          {STATE_TAX[h.state].note} {ESTATE_RULES[h.state]?.note}
        </p>
      )}
    </>
  );
}
