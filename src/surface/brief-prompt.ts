/**
 * surface/brief-prompt — 生成可持久的 user-role 冷启动简报消息（数据非指令）。
 *
 * 参照 DSH 自带 latest-reminder：使用独立 source.kind 归因，不冒充真实用户输入；
 * 不引入 @deepseek-ai/dsh-llm 运行时依赖。
 */

import { randomUUID } from "node:crypto";

export const BRIEF_SOURCE_KIND = "dsh-shadow-brief";

export interface BriefMessage {
  id: string;
  role: "user";
  content: { type: "text"; text: string }[];
  source: { kind: string; form: "notice"; summary: string };
}

export const createBriefMessage = (text: string, summary = "cold-start brief"): BriefMessage => ({
  id: randomUUID(),
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: BRIEF_SOURCE_KIND, form: "notice", summary },
});

/**
 * 插到最后一条真实用户消息之后；若本轮没有用户消息（例如自动压缩后的工具续步），
 * 插在 runtime-context 消息之前。保留其他插件的提醒不动。
 */
export const insertBriefMessage = (messages: any[], brief: BriefMessage): any[] => {
  const arr = Array.isArray(messages) ? messages : [];
  let after = -1;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i]?.source?.kind === "user") { after = i; break; }
  }
  if (after >= 0) return [...arr.slice(0, after + 1), brief, ...arr.slice(after + 1)];
  const rt = arr.findIndex((m) => m?.source?.kind === "runtime-context");
  if (rt >= 0) return [...arr.slice(0, rt), brief, ...arr.slice(rt)];
  return [...arr, brief];
};
