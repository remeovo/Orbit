import { Input } from "../beui/components/motion/input";
import { Button } from "../beui/components/motion/button/base";
import { Search, X } from "lucide-react";
import { useRef } from "react";
import { WorkspaceSidebarTrigger } from "./WorkspaceSidebarTrigger";

/** 工作区位置与当前页面筛选。 */
export function WorkspaceTopBar({
  title, query, searchPlaceholder, onQueryChange,
}: {
  title: string;
  query: string;
  searchPlaceholder?: string;
  onQueryChange: (value: string) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  return (
    <header className="workspace-topbar">
      <div className="workspace-topbar-leading">
        <WorkspaceSidebarTrigger />
        <div className="workspace-location">
          <strong title={title}>{title}</strong>
        </div>
      </div>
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
    </header>
  );
}
