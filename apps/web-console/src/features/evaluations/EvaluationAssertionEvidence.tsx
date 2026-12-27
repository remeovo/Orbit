import type { EvaluationAssertion, EvaluationCheck } from "@orbit/runtime-contracts";

/** Render expected output or tool behavior beside the observed value. */
export function EvaluationAssertionEvidence({ assertion, check }: { assertion?: EvaluationAssertion; check: EvaluationCheck }) {
  if (assertion?.kind === "tool_call") return <>
    <p>预期调用 {assertion.count} 次</p>
    {assertion.args !== undefined && <p>参数 <code className="break-all">{JSON.stringify(assertion.args)}</code></p>}
    <p>实际匹配 {String(check.actual)} 次</p>
  </>;
  return <>
    {assertion?.kind === "equals" && <p>预期 {JSON.stringify(assertion.expected)}</p>}
    {assertion?.kind === "quote" && <p>预期逐字引用 {assertion.input}</p>}
    <p>{check.actual === undefined ? "缺少字段" : `实际 ${JSON.stringify(check.actual)}`}</p>
  </>;
}
