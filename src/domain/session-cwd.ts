/**
 * v2 domain — 会话 cwd 的**唯一读取口径**（ADR-0043）。
 *
 * 问题：同一个事实（这个 agent 属于哪个工作区）此前有两套来源——读侧用 `session.header.cwd`（活会话），
 * 写侧用 `capture.cwdByAgent ?? cwdBySession`（事件到达时缓存的快照）。两边一旦不一致，就会出现
 * 「记到 A 工作区、从 B 工作区读」这种最难查的错位。
 *
 * 口径（写死在一处，读/写都走它）：**活会话 > agent 缓存 > session 缓存**。
 * 为什么活会话优先：它是宿主当前认定的值；缓存只是「事件到达时的值」，用于会话已结束/未挂载时的回落。
 *
 * 纯函数、无 I/O；空串按「没有」处理（不把 `""` 当合法 cwd）。
 */

export const cwdOf = (
  live: unknown,
  cachedByAgent?: unknown,
  cachedBySession?: unknown,
): string | undefined => {
  for (const c of [live, cachedByAgent, cachedBySession]) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return undefined;
};
