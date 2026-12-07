import {
  CARD_TARGET_CLASS, Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle,
} from "../../../components/beui/components/motion/card";
import { Button } from "../../../components/beui/components/motion/button/base";
import type { AgentProfile } from "../../../api/index";

/** 在 BeUI Card 中展示可浏览的 Agent 资料和最近状态。 */
export function AgentCollectionCard({ agent, lifecycle, testLabel, onOpen }: {
  agent: AgentProfile;
  lifecycle: string;
  testLabel: string;
  onOpen: (agent: AgentProfile) => void;
}) {
  const updatedAt = agent.updatedAt ? new Date(agent.updatedAt) : undefined;
  return (
    <Card size="compact" interactive className="agent-gallery-card min-w-0">
      <CardHeader>
        <CardTitle as="h2" className="wrap-anywhere">{agent.name}</CardTitle>
        <CardDescription className="line-clamp-2 wrap-anywhere">
          {agent.description || agent.scenario || "暂无简介"}
        </CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" className={CARD_TARGET_CLASS} aria-label={`打开 ${agent.name}`}
            onClick={() => onOpen(agent)}>
            查看
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <dl className="divide-y divide-border">
          <div className="flex justify-between gap-4 py-2.5 first:pt-0">
            <dt className="text-muted-foreground">模型</dt>
            <dd className="font-medium text-foreground">{agent.configuration?.modelId ? "已配置" : "待选择"}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5 last:pb-0">
            <dt className="text-muted-foreground">技能</dt>
            <dd className="font-medium text-foreground">{agent.skills.length} 项</dd>
          </div>
        </dl>
      </CardContent>
      <CardFooter className="mt-auto flex-wrap justify-between text-xs text-muted-foreground">
        <span>{lifecycle} · {testLabel}</span>
        <time dateTime={updatedAt?.toISOString()}>
          {updatedAt ? new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(updatedAt) : "未记录"}
        </time>
      </CardFooter>
    </Card>
  );
}
