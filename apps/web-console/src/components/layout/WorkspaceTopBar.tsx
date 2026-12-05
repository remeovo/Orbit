import { Input } from "../beui/components/motion/input";
import { Button } from "../beui/components/motion/button/base";
import { PanelLeft, Plus, Search, X } from "lucide-react";
import { useRef } from "react";
import { AnimatedSidebarTrigger } from "../beui/components/motion/animated-sidebar";

/** 工作区位置、当前页面筛选与主要操作。 */
export function WorkspaceTopBar({
  title, status, primary, query, searchPlaceholder, onQueryChange, onPrimary, primaryDisabled,
}: {
  title: string;
  status?: string;
  primary?: string;
  query: string;
  searchPlaceholder?: string;
  onQueryChange: (value: string) => void;
  onPrimary?: () => void;
  primaryDisabled?: boolean;
}) {
  const search = useRef<HTMLInputElement>(null);
  return (
    <header className="workspace-topbar">
      <div className="workspace-topbar-leading">
        <AnimatedSidebarTrigger className="workspace-sidebar-trigger" title="切换侧栏">
          <PanelLeft size={19} aria-hidden="true" />
        </AnimatedSidebarTrigger>
        <div className="workspace-location">
          <span>工作空间</span>
          <strong title={title}>{title}</strong>
        </div>
      </div>
      {status ? <span className="workspace-status">{status}</span> : null}
      {searchPlaceholder ? (
        <Input
          className="workspace-search"
          classNames={{ field: "workspace-search-field", input: "text-[13px] pl-9 pr-9" }}
          ref={search}
          aria-label={searchPlaceholder}
          value={query}
          placeholder={searchPlaceholder}
          onChange={onQueryChange}
          leftIcon={<Search aria-hidden="true" />}
          rightIcon={query ? <Button size="icon" variant="ghost" aria-label="清空搜索" onClick={() => {
            onQueryChange("");
            search.current?.focus();
          }}><X aria-hidden="true" /></Button> : undefined}
        />
      ) : null}
      {primary ? (
        <Button type="button" className="btn btn-primary workspace-primary" variant="primary" size="md" disabled={primaryDisabled} onClick={onPrimary}>
          <Plus aria-hidden="true" /><span>{primary}</span>
        </Button>
      ) : null}
    </header>
  );
}
