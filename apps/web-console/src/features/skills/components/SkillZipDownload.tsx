import { useEffect, useRef, useState } from "react";
import type { OrganizationTextSkillPackage } from "@orbit/runtime-contracts";
import { Button } from "../../../components/beui/components/motion/button/base";
import { getErrorMessage } from "../../../lib/errors/error-factory";

/** Fetch the selected version on demand and save its portable archive. */
export function SkillZipDownload({ id, version, load, disabled }: {
  id: string; version: string; load: (signal: AbortSignal) => Promise<OrganizationTextSkillPackage["files"]>; disabled?: boolean;
}) {
  const active = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError("");
    try {
      const files = await load(controller.signal);
      if (controller.signal.aborted) return;
      const archive = await (await import("../skill-zip")).writeSkillZip(id, files);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(archive);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${id}-${version}.zip`;
      try { link.click(); }
      finally { window.setTimeout(() => URL.revokeObjectURL(url), 0); }
    } catch (cause) { if (!controller.signal.aborted) setError(getErrorMessage(cause)); }
    finally { active.current = undefined; if (!controller.signal.aborted) setBusy(false); }
  }
  return <><Button type="button" variant="outline" size="sm" disabled={busy || disabled} onClick={() => void download()}>下载技能 ZIP</Button>
    {error ? <p role="alert" className="agent-field-error">{error}</p> : null}</>;
}
