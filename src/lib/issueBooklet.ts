// 定義議題列印小冊的章節、路由與生成資料。
export const bookletBriefingSections = [
  { field: 'narrative', label: 'issue_booklet_narrative' },
  { field: 'consensus', label: 'issue_tab_consensus' },
  { field: 'disputes', label: 'issue_tab_disputes' },
  { field: 'positions', label: 'issue_tab_positions' },
] as const
