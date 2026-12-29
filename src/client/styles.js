// 工作台样式 —— 令牌级对齐 LegacySQL SqlTheme.cs：
//   亮色 = N6「纸白·高调」纯中性灰（无彩度；只有功能色和语法 token 保留色相）；
//   暗色保持原推导表（bg #262626 基准）。
//   布局几何：左树 230px(min160)+6px 拖带 | 页签条 30px | 命令栏 30px | 编辑器:结果 = 2:3 | 常驻状态条。
//   页签 = Edge 式：头顶满条带、激活=卡片底+2px 顶部强调条、非激活悬停浮出、1px 交汇分隔线。

export const stylesheet = `
/* ── 令牌（亮色 = N6 纸白·高调：壳 F0 / 左栏 F5 / 画布 FC / 结果 F7 / 强调 3C）── */
.dbw-root,.dbw-theme{
  --dbw-accent:#3C3C3C;
  --dbw-accent-soft:rgba(60,60,60,.08);
  --dbw-tabline:#005FB8;   /* 激活页签顶线=VS Code Light Modern 蓝（其余强调保持 N6 中性灰） */
  --dbw-toggle-on:#005FB8; /* 结果区显隐钮开启态=旧版蓝 */
  --dbw-text:#141414; --dbw-text2:#4A4A4A; --dbw-text3:#767676;
  --dbw-card:#FCFCFC; --dbw-sub:#F0F0F0; --dbw-left:#F5F5F5; --dbw-input:#FFFFFF;
  --dbw-strip:#F0F0F0; --dbw-tabhover:#F7F7F7; --dbw-tabsep:rgba(0,0,0,.08);
  --dbw-tabedge:#C9C9C9;   /* 聚焦按钮与页签区之间的结构分隔线（比页签交汇线更明显） */
  --dbw-divider:#D8D8D8; --dbw-hair:rgba(0,0,0,.075);
  --dbw-cardborder:#D8D8D8; --dbw-inputborder:#C9C9C9;
  --dbw-results:#F7F7F7; --dbw-wellshadow:rgba(0,0,0,.06);
  --dbw-danger:#B0493F; --dbw-green:#3F7F5F; --dbw-warn:#8A621C;
  --dbw-listhover:#F0F0F0; --dbw-listsel:#E6E6E6; --dbw-tablehead:#FFFFFF;
  --dbw-badge-fg:#3C3C3C;   /* 补全徽标字色=中性强调灰 */
  --dbw-linehl:#F3F3F3; --dbw-lineno:#9E9E9E; --dbw-linenoactive:#3C3C3C;
  --dbw-sel:#D6D6D6; --dbw-guide:#DCDCDC;
  --dbw-hl-key:#0000FF; --dbw-hl-comment:#008000; --dbw-hl-string:#A31515;
  --dbw-hl-sysfunc:#FF00FF; --dbw-hl-sysobj:#008000; --dbw-hl-sysproc:#800000; --dbw-hl-op:#808080;
  --dbw-caret:#141414;
  --dbw-sbt:0,0,0;   /* 滚动条药丸 tint：亮色=黑 */
}
.dbw-theme{color-scheme:light}
@media (prefers-color-scheme: dark){
  .dbw-root,.dbw-theme{
    --dbw-accent:#3584E4;
    --dbw-accent-soft:rgba(53,132,228,.19);
    --dbw-tabline:#3584E4;
    --dbw-toggle-on:#3584E4;
    --dbw-text:#E8E8EC; --dbw-text2:#9A9AA0; --dbw-text3:#7D7D82;
    --dbw-card:#373737; --dbw-sub:#262626; --dbw-left:#313131; --dbw-input:#3C3C3C;
    --dbw-strip:#2B2B2B; --dbw-tabhover:#313131; --dbw-tabsep:rgba(255,255,255,.2);
    --dbw-tabedge:rgba(255,255,255,.28);
    --dbw-divider:rgba(255,255,255,.08); --dbw-hair:rgba(255,255,255,.08);
    --dbw-cardborder:rgba(255,255,255,.1); --dbw-inputborder:rgba(255,255,255,.2);
    --dbw-results:var(--dbw-card); --dbw-wellshadow:transparent;
    --dbw-danger:#FF8A7A; --dbw-green:#3FB950; --dbw-warn:#F59E0B;
    --dbw-listhover:#404040; --dbw-listsel:#4D4D4D; --dbw-tablehead:#3C3C3C;
    --dbw-badge-fg:#60A5FA;   /* 暗色现代蓝（blue-400） */
    --dbw-linehl:#3B3B3B; --dbw-lineno:#7D7D82; --dbw-linenoactive:#E8E8EC;
    --dbw-sel:#264F78; --dbw-guide:#454545;
    --dbw-hl-key:#569CD6; --dbw-hl-comment:#6A9955; --dbw-hl-string:#CE9178;
    --dbw-hl-sysfunc:#DC8AFF; --dbw-hl-sysobj:#57C785; --dbw-hl-sysproc:#D16969; --dbw-hl-op:#A6A6B0;
    --dbw-caret:#E8E8EC;
    --dbw-sbt:255,255,255;   /* 暗色 tint=白 */
  }
  .dbw-theme{color-scheme:dark}
}

.dbw-root{display:flex;flex-direction:row;height:100%;min-height:0;width:100%;overflow:hidden;background:var(--dbw-sub);color:var(--dbw-text);font-size:13px;line-height:1.4}

/* ── 页签条（30px，Edge 式）── */
.dbw-tabstrip{display:flex;align-items:stretch;height:30px;flex:none;background:var(--dbw-strip);min-width:0;box-shadow:inset 0 -1px 0 var(--dbw-divider)}
.dbw-tabstrip-scroll{display:flex;overflow-x:auto;overflow-y:hidden;flex:1;min-width:0;scrollbar-width:none;border-left:1px solid var(--dbw-tabedge)}
.dbw-tabstrip-scroll::-webkit-scrollbar{display:none}
.dbw-tab{display:flex;align-items:center;gap:6px;padding:0 10px;flex:none;height:100%;background:transparent;border:none;border-right:1px solid var(--dbw-tabsep);color:var(--dbw-text2);font-size:12px;cursor:pointer;white-space:nowrap;box-shadow:none}
.dbw-tab:hover{background:var(--dbw-tabhover)}
.dbw-tab.active{background:var(--dbw-card);color:var(--dbw-text);box-shadow:inset 0 2px 0 var(--dbw-tabline)}
.dbw-tab-dot{width:7px;height:7px;border-radius:50%;flex:none}
.dbw-tab-dot[data-dirty='0']{background:transparent}
.dbw-tab-dot[data-dirty='1']{background:var(--dbw-warn)}
.dbw-tab-conn{color:var(--dbw-green);font-size:9px;display:none;line-height:1}
.dbw-tab-conn[data-on='1']{display:inline}
.dbw-tab-x{margin-left:2px;color:var(--dbw-text3);border-radius:3px;padding:0 3px;line-height:1}
.dbw-tab-x:hover{background:var(--dbw-listhover);color:var(--dbw-danger)}
/* 新建查询：就地跟在末页签后面；页签铺满时 sticky 钉在滚动区右缘（「全部页签」▾ 左侧），
   不随页签滚走。背景取条带色，遮挡从下面滚过的页签；右分隔线交给它自己，末页签不再画右框。 */
.dbw-addtab{position:sticky;right:0;z-index:1;flex:none;width:26px;display:flex;align-items:center;justify-content:center;background:var(--dbw-strip);border:none;border-left:1px solid var(--dbw-tabsep);color:var(--dbw-text2);font-size:15px;cursor:pointer;height:100%}
.dbw-tabstrip-scroll>.dbw-tab:nth-last-child(2){border-right:none}
.dbw-addtab svg{width:15px;height:15px;display:block}
.dbw-addtab:hover{background:var(--dbw-tabhover)}
.dbw-tablist{flex:none;width:24px;display:flex;align-items:center;justify-content:center;background:transparent;border:none;color:var(--dbw-text2);cursor:pointer;height:100%;padding:0}
.dbw-tablist svg{width:14px;height:14px;display:block}
.dbw-tablist:hover{background:var(--dbw-tabhover);border-radius:5px}
.dbw-tablist[data-open='1']{background:var(--dbw-tabhover);border-radius:5px;color:var(--dbw-text)}
.dbw-treeshow{flex:none;width:26px;display:flex;align-items:center;justify-content:center;background:transparent;border:none;color:var(--dbw-text2);cursor:pointer;height:100%}
.dbw-treeshow svg{width:16px;height:16px;display:block}
.dbw-treeshow:hover{background:var(--dbw-tabhover)}
.dbw-focusbtn{flex:none;width:28px;display:flex;align-items:center;justify-content:center;background:transparent;border:none;color:var(--dbw-text2);cursor:pointer;height:100%;padding:0}
.dbw-focusbtn svg{width:16px;height:16px;display:block}
.dbw-focusbtn:hover{background:var(--dbw-tabhover);color:var(--dbw-text)}
.dbw-focusmenu{position:fixed;z-index:10020;min-width:244px;padding:4px 0;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);font-size:12px;color:var(--dbw-text);user-select:none}
.dbw-focusmenu-item{display:flex;align-items:center;gap:8px;padding:6px 12px;line-height:18px;cursor:pointer;white-space:nowrap}
.dbw-focusmenu-item:hover{background:var(--dbw-listhover)}
.dbw-focusmenu-glyph{flex:none;width:16px;height:16px;display:flex;align-items:center;justify-content:center;color:var(--dbw-text2)}
.dbw-focusmenu-item[data-active='1'],.dbw-focusmenu-item[data-active='1'] .dbw-focusmenu-glyph{color:var(--dbw-accent)}
.dbw-focusmenu-label{flex:1 1 auto}
.dbw-focusmenu-check{flex:none;width:12px;margin-left:8px;color:var(--dbw-accent);font-size:11px;text-align:right}
.dbw-tabmenu{position:fixed;z-index:10020;min-width:208px;max-width:min(340px,80vw);max-height:min(60vh,520px);overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--dbw-cardborder) transparent;padding:4px 0;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);font-size:12px;color:var(--dbw-text);user-select:none}
.dbw-tabmenu-item{display:flex;align-items:center;gap:7px;padding:5px 12px;line-height:18px;cursor:pointer;white-space:nowrap}
.dbw-tabmenu-item:hover{background:var(--dbw-listhover)}
.dbw-tabmenu-item[data-active='1']{color:var(--dbw-accent)}
.dbw-tabmenu-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;max-width:224px}
.dbw-tabmenu-conn{flex:none;color:var(--dbw-green);font-size:9px;line-height:1}
.dbw-tabmenu-err{flex:none;color:var(--dbw-warn);font-size:10px;line-height:1}
.dbw-tabmenu-check{flex:none;width:12px;margin-left:auto;color:var(--dbw-accent);font-size:11px;text-align:right}
.dbw-progress{height:2px;background:var(--dbw-strip);flex:none;position:relative;overflow:hidden}
.dbw-progress[data-on='1']::after{content:'';position:absolute;left:0;top:0;height:100%;width:30%;background:var(--dbw-accent);animation:dbw-slide 1s linear infinite}
@keyframes dbw-slide{from{left:-30%}to{left:100%}}

/* ── 命令栏（30px，与页签条同高：连接簇 + 动作图标组 + 右端状态）── */
.dbw-cmdbar{display:flex;align-items:center;gap:4px;height:30px;flex:none;padding:0 2px 0 6px;background:var(--dbw-strip);border-bottom:1px solid var(--dbw-divider);min-width:0;container-type:inline-size}
@container (max-width: 240px){.dbw-cmdbar .dbw-cmd-undo,.dbw-cmdbar .dbw-cmd-comment{display:none}}
@container (max-width: 170px){.dbw-cmdbar .dbw-cmd-plan,.dbw-cmdbar .dbw-sep-plan{display:none}}
.dbw-pillrow{display:flex;align-items:center;gap:4px;min-width:0}
.dbw-pill{display:flex;align-items:center;gap:4px;height:24px;padding:0 7px 0 6px;border-radius:6px;background:var(--dbw-listhover);border:none;color:var(--dbw-text2);font-size:11.5px;cursor:pointer;white-space:nowrap;overflow:hidden;box-sizing:border-box}
.dbw-pill:hover{background:var(--dbw-listsel)}
@media (prefers-color-scheme: light){
  .dbw-pill{background:var(--dbw-input);border:1px solid var(--dbw-inputborder)}
}
.dbw-pill-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.dbw-pill-text[data-state='on']{color:var(--dbw-text);font-weight:600}
.dbw-pill-text[data-state='broken']{color:var(--dbw-danger);font-weight:600}
.dbw-pill-text[data-state='off']{color:var(--dbw-text3)}
.dbw-pill .dbw-pill-dot{width:7px;height:7px;border-radius:50%;flex:none}
.dbw-pill .dbw-pill-dot[data-on='1']{background:var(--dbw-green)}
.dbw-pill .dbw-pill-dot[data-on='0']{background:var(--dbw-text3)}
.dbw-quickconnect{background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:12px;color:var(--dbw-text2);padding:3px 8px;font-size:12px;max-width:180px;height:24px}
.dbw-cmdsep{width:1px;height:16px;background:var(--dbw-divider);margin:0 4px;flex:none}
.dbw-icon{display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:5px;background:transparent;border:none;color:var(--dbw-text2);cursor:pointer;font-size:14px;padding:0}
.dbw-icon svg{width:16px;height:16px;display:block}
.dbw-icon:hover:not(:disabled){background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-icon:disabled{opacity:.4;cursor:default}
.dbw-icon.exec{color:var(--dbw-green);font-size:15px}
.dbw-icon.exec[data-running='1']{color:var(--dbw-danger)}
.dbw-icon[data-on='1']{color:var(--dbw-accent)}
.dbw-icon.dbw-cmd-results[data-on='1']{color:var(--dbw-toggle-on)}
/* 右端保存/打开：SSMS 工具栏同款彩色图标（金文件夹 / 深蓝软盘），深色主题换一档明度 */
.dbw-cmdbar>.dbw-fileico{width:26px;height:26px;color:var(--dbw-text)}
.dbw-fileico .dbw-ssms-body,.dbw-fileico .dbw-ssms-slider{fill:#00498A}
.dbw-fileico .dbw-ssms-shutter{fill:#CBCDDD}
.dbw-fileico .dbw-ssms-folder-line{stroke:#D3A35B}
.dbw-fileico .dbw-ssms-folder-flap{fill:#D3A35B}
.dbw-fileico .dbw-ssms-arrow{stroke:#1B5790}
.dbw-fileico .dbw-ssms-arrowhead{fill:#1B5790}
/* 执行钮旁「分析」：SSMS 同款绿色对勾（固定色，深色主题提一档明度） */
.dbw-cmdbar .dbw-ssms-check{stroke:#2E9E38}
@media (prefers-color-scheme: dark){
  .dbw-fileico .dbw-ssms-body,.dbw-fileico .dbw-ssms-slider{fill:#3E86C8}
  .dbw-fileico .dbw-ssms-shutter{fill:#C6CBD8}
  .dbw-fileico .dbw-ssms-folder-line{stroke:#DCB06D}
  .dbw-fileico .dbw-ssms-folder-flap{fill:#DCB06D}
  .dbw-fileico .dbw-ssms-arrow{stroke:#5C9CD9}
  .dbw-fileico .dbw-ssms-arrowhead{fill:#5C9CD9}
  .dbw-cmdbar .dbw-ssms-check{stroke:#4FC158}
}
/* 悬停保存钮弹出的「保存 / 另存为」菜单 */
.dbw-filemenu{position:fixed;z-index:10020;min-width:140px;padding:4px 0;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);font-size:12px;color:var(--dbw-text);user-select:none}
.dbw-filemenu-item{display:flex;align-items:center;gap:18px;width:100%;padding:5px 12px;border:none;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:18px;text-align:left;white-space:nowrap;cursor:pointer}
.dbw-filemenu-item:hover{background:var(--dbw-listhover)}
.dbw-filemenu-key{margin-left:auto;color:var(--dbw-text3);font-size:11px}
.dbw-cmdstatus{margin-left:auto;display:flex;gap:10px;align-items:center;color:var(--dbw-text3);font-size:12px;overflow:hidden;white-space:nowrap}

/* ── 主区：左树 230px + 6px 拖带 + 右侧 ── */
.dbw-left{width:230px;min-width:160px;flex:none;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--dbw-left)}
.dbw-left[data-hidden='1']{width:0!important;min-width:0;border-right:none;overflow:hidden}
.dbw-vsplit{width:6px;flex:none;cursor:col-resize;background:transparent;position:relative}
.dbw-vsplit::after{content:'';position:absolute;right:0;top:0;bottom:0;width:1px;background:var(--dbw-inputborder)}
.dbw-vsplit[data-hidden='1']{display:none}
.dbw-rightcol{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:var(--dbw-card)}

/* ── 左树 ── */
.dbw-tree{display:flex;flex-direction:column;flex:1;min-height:0}
.dbw-tree-empty{align-items:center;justify-content:center}
.dbw-tree-filter{padding:6px;border-bottom:1px solid var(--dbw-hair);flex:none;display:flex;flex-direction:column;gap:4px}
.dbw-tree-filter input,.dbw-dbselect{width:100%;box-sizing:border-box;background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:4px;color:var(--dbw-text);padding:3px 8px;font-size:12px}
/* 树区样式隔离：宿主全局规则不得渗入行布局 */
.dbw-tree div,.dbw-tree span{display:block;position:static;float:none;clear:none;line-height:20px;height:auto;min-height:0;margin:0;box-sizing:border-box;transform:none}
.dbw-tree .dbw-row{display:flex;align-items:center;gap:5px;height:22px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;cursor:pointer;user-select:none}
.dbw-tree .dbw-row:hover{background:var(--dbw-listhover)}
.dbw-tree .dbw-tw{display:flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;color:var(--dbw-text3);overflow:visible}
.dbw-tree .dbw-ic{display:flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;overflow:visible}
.dbw-tree .dbw-coltype{display:block;flex:none;overflow:visible}
.dbw-tree .dbw-tw svg{width:14px;height:14px;display:block}
.dbw-tree .dbw-ic svg{width:16px;height:16px;display:block}
.dbw-tree-pane{flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.dbw-tree-body{flex:1;overflow:auto;min-height:0;padding:4px 0;scrollbar-width:none}
.dbw-tree-pane .dbw-tree-body::-webkit-scrollbar{width:0;height:0;display:none}
.dbw-tree-sb{position:absolute;top:0;right:2px;bottom:0;width:12px;pointer-events:none;opacity:0;transition:opacity .12s ease;z-index:3}
.dbw-tree-sb[data-on='1']{opacity:1}
.dbw-tree-sb-thumb{position:absolute;left:2px;width:8px;border-radius:4px;background:rgba(var(--dbw-sbt),.42);pointer-events:none;transition:background-color .12s ease}
.dbw-tree-sb[data-on='1'] .dbw-tree-sb-thumb{pointer-events:auto}
.dbw-tree-sb-thumb:hover{background:rgba(var(--dbw-sbt),.6)}
.dbw-tree-sb-thumb:active{background:rgba(var(--dbw-sbt),.72)}
.dbw-tree-body .dbw-row{cursor:pointer}
.dbw-tree-body .dbw-row:hover{background:var(--dbw-listhover)}
.dbw-tree-body .dbw-row[data-selected='1']{background:var(--dbw-listsel)}
.dbw-vlist{position:relative}
.dbw-vrow{position:absolute;left:0;right:0;height:22px}
.dbw-hint-row{height:22px;line-height:22px;padding:0 8px 0 24px;color:var(--dbw-text3);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-hint-row[data-kind='error']{color:var(--dbw-danger)}
.dbw-row{display:flex;align-items:center;gap:5px;padding:1px 8px;line-height:20px;height:22px;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:none;flex:none}
.dbw-tw{display:flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;color:var(--dbw-text3)}
.dbw-tw svg{width:14px;height:14px;display:block}
.dbw-ic{display:flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
.dbw-ic svg{width:16px;height:16px;display:block}
.dbw-node.folder>.dbw-row{color:var(--dbw-text)}
.dbw-node.group>.dbw-row{color:var(--dbw-text2)}
.dbw-node.obj>.dbw-row{color:var(--dbw-text)}
.dbw-node.col>.dbw-row{color:var(--dbw-text2)}
.dbw-coltype{color:var(--dbw-text3);font-size:11px;margin-left:4px}
.dbw-hint{color:var(--dbw-text3);padding:10px;font-size:12px;text-align:center}
.dbw-hint.error{color:var(--dbw-danger);white-space:pre-wrap}
.dbw-tree-toast{position:absolute;left:8px;right:8px;bottom:36px;z-index:720;padding:6px 10px;border-radius:5px;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);box-shadow:0 4px 16px rgba(0,0,0,.22);color:var(--dbw-text2);font-size:11.5px;line-height:16px;white-space:normal;word-break:break-all;pointer-events:none}
.dbw-tree-toast[data-kind='error']{color:var(--dbw-danger)}

/* ── 编辑器 / 结果区（2:3）── */
.dbw-editor-host{flex:2 1 0;min-height:60px;position:relative;overflow:hidden}
.dbw-editor{height:100%;overflow:hidden}
.dbw-results-host{flex:3 1 0;min-height:60px;border-top:1px solid var(--dbw-divider);display:flex;min-height:0;overflow:hidden;background:var(--dbw-results)}
.dbw-results-host[data-hidden='1']{display:none}
/* 结果区保持 N6 之前的 VS Code Light Modern 配色：白底/F2 列头/E5 网格线/蓝强调/ADD6FF 选区；深色不变 */
@media (prefers-color-scheme: light){
  .dbw-results-host{
    --dbw-results:#FFFFFF;
    --dbw-wellshadow:transparent;
    --dbw-accent:#005FB8;
    --dbw-accent-soft:rgba(0,95,184,.12);
    --dbw-text:#3B3B3B;
    --dbw-text2:#616161;
    --dbw-text3:#767676;
    --dbw-card:#FFFFFF;
    --dbw-sub:#F8F8F8;
    --dbw-strip:#F8F8F8;
    --dbw-divider:#E5E5E5;
    --dbw-hair:#E5E5E5;
    --dbw-cardborder:#E5E5E5;
    --dbw-inputborder:#CECECE;
    --dbw-input:#FFFFFF;
    --dbw-listhover:#F2F2F2;
    --dbw-listsel:#E8E8E8;
    --dbw-tablehead:#F2F2F2;
    --dbw-danger:#CD3131;
    --dbw-green:#1A7F37;
    --dbw-warn:#B45309;
    --dbw-sel:#ADD6FF;
    --dbw-caret:#3B3B3B;
  }
}
.dbw-hsplit{height:5px;flex:none;cursor:row-resize;background:transparent;position:relative}
.dbw-hsplit::before{content:'';position:absolute;left:0;right:0;bottom:0;height:1px;background:var(--dbw-divider)}
.dbw-hsplit:hover::before,.dbw-hsplit:active::before{background:var(--dbw-accent)}
.dbw-editor-host[data-hidden='1'],.dbw-editor-host{flex-basis:0}
.dbw-results-host{flex-basis:0}
.dbw-mini{background:transparent!important;border:none!important;outline:none!important;box-shadow:none!important;color:var(--dbw-text2,#9da2a8);cursor:pointer;font-size:13px;padding:2px 6px;border-radius:4px}
.dbw-mini svg{width:14px;height:14px;display:block;margin:auto}
.dbw-mini:hover{background:var(--dbw-listhover,#F2F2F2)!important}
.dbw-mini:focus,.dbw-mini:focus-visible{outline:none!important;box-shadow:none!important}

/* ── 滚动条（SqlSubtleScrollBar 参数 + 用户裁定"原生滚动条一直可见"：idle α 提到 0x45
   常显清晰，hover/drag 0x73/0x9E 三档不变；16px 轨道/药丸 10px/最小长 80）── */
.dbw-root *::-webkit-scrollbar{width:16px;height:16px;background:transparent}
.dbw-root *::-webkit-scrollbar-track{background:transparent}
.dbw-root *::-webkit-scrollbar-corner{background:transparent}
.dbw-root *::-webkit-scrollbar-thumb{border-radius:6px;border:3px solid transparent;background-clip:padding-box;background-color:rgba(var(--dbw-sbt),0.27)}
.dbw-root *:hover::-webkit-scrollbar-thumb{border-width:2px;background-color:rgba(var(--dbw-sbt),0.45)}
.dbw-root *::-webkit-scrollbar-thumb:hover{border-width:2px;background-color:rgba(var(--dbw-sbt),0.45)}
.dbw-root *::-webkit-scrollbar-thumb:active{border-width:2px;background-color:rgba(var(--dbw-sbt),0.62)}
.dbw-root *::-webkit-scrollbar-thumb:vertical{min-height:80px}
.dbw-root *::-webkit-scrollbar-thumb:horizontal{min-width:80px}
.dbw-statusbar .dbw-mini{border-radius:3px;padding:1px 6px;color:var(--dbw-text3)}
.dbw-statusbar .dbw-mini.on{color:var(--dbw-accent)}
.dbw-statusbar .dbw-mini:disabled{opacity:.35;cursor:default}
.dbw-mini:focus,.dbw-mini:focus-visible,.dbw-icon:focus,.dbw-icon:focus-visible{outline:none}
.dbw-mini:focus-visible,.dbw-icon:focus-visible{box-shadow:inset 0 0 0 1px var(--dbw-accent)}
.dbw-results{display:flex;flex-direction:column;flex:1;min-height:0;width:100%;background:var(--dbw-results)}
.dbw-results-tabs{display:flex;align-items:center;gap:2px;padding:0 8px;height:28px;flex:none;border-bottom:1px solid var(--dbw-hair);background:var(--dbw-strip)}
.dbw-rtab{background:transparent;border:none;border-bottom:2px solid transparent;color:var(--dbw-text2);padding:0 12px;font-size:12px;height:100%;cursor:pointer}
.dbw-rtab.active{color:var(--dbw-text);border-bottom-color:var(--dbw-accent)}
.dbw-results-status{margin-left:auto;display:flex;gap:12px;align-items:center;color:var(--dbw-text3);font-size:12px;padding-right:8px;overflow:hidden}
.dbw-status-error{color:var(--dbw-danger);max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-spin{color:var(--dbw-accent)}
.dbw-results-body{flex:1;overflow:auto;min-height:0;min-width:0;box-shadow:inset 0 8px 8px -8px var(--dbw-wellshadow)}
.dbw-grid-pages{display:flex;flex-direction:column;height:100%;min-width:0;overflow:hidden}
.dbw-grid-area{position:relative;flex:1;min-height:0;min-width:0;display:flex;flex-direction:column}
/* overflow-anchor:none —— 占位行高随窗口每帧变化，浏览器若按锚点补偿会和脚本 scrollTop 对冲 */
.dbw-grid-wrap{flex:1;overflow:auto;min-height:0;min-width:0;display:flex;flex-direction:column;align-items:stretch;overflow-anchor:none}
.dbw-grid-wrap>table{flex:none}
/* 原生纵横条都隐藏换覆盖式自绘（原生条拖拽走合成线程，快速拖动会先露空帧）；
   两条常显浅色以便随时可拖，hover/拖拽时加深 */
.dbw-grid-wrap::-webkit-scrollbar{width:0;height:0}
.dbw-grid-sb{position:absolute;top:0;right:2px;width:12px;pointer-events:none;z-index:3}
.dbw-grid-sb-thumb{position:absolute;left:2px;width:8px;border-radius:4px;background:rgba(var(--dbw-sbt),.2);pointer-events:auto;transition:background-color .12s ease,left .12s ease,width .12s ease,border-radius .12s ease}
.dbw-grid-sb-thumb:hover{background:rgba(var(--dbw-sbt),.45);left:1px;width:10px;border-radius:5px}
.dbw-grid-sb-thumb:active{background:rgba(var(--dbw-sbt),.6);left:1px;width:10px;border-radius:5px}
.dbw-grid-sb-h{position:absolute;left:2px;bottom:2px;height:12px;pointer-events:none;z-index:3}
.dbw-grid-sb-h-thumb{position:absolute;top:2px;height:8px;border-radius:4px;background:rgba(var(--dbw-sbt),.2);pointer-events:auto;transition:background-color .12s ease,top .12s ease,height .12s ease,border-radius .12s ease}
.dbw-grid-sb-h-thumb:hover{background:rgba(var(--dbw-sbt),.45);top:1px;height:10px;border-radius:5px}
.dbw-grid-sb-h-thumb:active{background:rgba(var(--dbw-sbt),.6);top:1px;height:10px;border-radius:5px}
.dbw-grid-hspace{flex:none;height:12px}
/* 底部横向滚动条常驻可视区：sticky 钉底，垂直滚动时不消失（与网格原生横滚双向同步） */
.dbw-hbottombar{position:sticky;bottom:0;z-index:2;flex:none;height:16px;overflow-x:auto;overflow-y:hidden;background:var(--dbw-results);border-top:1px solid var(--dbw-hair)}
.dbw-hbottombar>div{height:1px}
/* separate 边框：collapse 下 sticky 表头会被滚动行文字透绘（Chrome 合成 bug），独立边框稳定 */
.dbw-grid{border-collapse:separate;border-spacing:0;border-left:1px solid var(--dbw-hair);font-size:12px;font-family:'Cascadia Mono',Consolas,'Courier New',monospace}
.dbw-grid th{position:sticky;top:0;background:var(--dbw-tablehead);border:1px solid var(--dbw-hair);border-left-width:0;padding:3px 10px;text-align:left;z-index:1;color:var(--dbw-text);user-select:none}
.dbw-grid-colname{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 列头动作钮（升/降/漏斗/清除）：叠在右缘，显形时才让出列名宽度（复刻 LegacySQL 右上叠加层） */
.dbw-th-actions{position:absolute;right:7px;top:50%;transform:translateY(-50%);display:flex;align-items:center;max-width:calc(100% - 8px);overflow:hidden;background:var(--dbw-tablehead);padding-left:2px}
.dbw-col-resize{position:absolute;top:0;right:0;bottom:0;width:6px;cursor:col-resize;touch-action:none;user-select:none;z-index:2}
.dbw-col-resize:hover{border-right:1px solid var(--dbw-text3)}
html.dbw-resizing-columns,html.dbw-resizing-columns *{cursor:col-resize!important;user-select:none!important}
html.dbw-resizing-rows,html.dbw-resizing-rows *{cursor:row-resize!important;user-select:none!important}
.dbw-th-btn{width:14px;height:14px;border:none;border-radius:3px;background:transparent;color:var(--dbw-text3);padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none}
.dbw-th-btn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-th-btn.on{color:var(--dbw-accent)}
.dbw-th-btn svg{display:block}
.dbw-grid td{border:1px solid var(--dbw-hair);border-left-width:0;padding:2px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dbw-text)}
.dbw-grid .dbw-grid-spacer>td{border:0;padding:0}
.dbw-grid .dbw-colpad{border:0;padding:0}
.dbw-grid td.null{color:var(--dbw-text3);font-style:italic}
/* 行 hover / 行号整行选中 / 单元格区域选中（对照 SqlResultGrid）：前两者中性灰、区域选中为文本选中蓝；
   规则序即优先级（同权重后者胜），hover 不压过已选中格 */
.dbw-grid tbody tr.dbw-grow:hover>td{background:var(--dbw-listhover)}
.dbw-grid tbody tr.dbw-grow.rowsel>td{background:var(--dbw-listsel)}
.dbw-grid tbody tr.dbw-grow>td.sel{background:var(--dbw-sel)}
html.dbw-selecting-cells,html.dbw-selecting-cells *{cursor:default!important;user-select:none!important}
.dbw-grid-wrap:focus{outline:none}
.dbw-corner{display:flex;align-items:center;justify-content:center;width:100%;color:var(--dbw-text3)}
.dbw-grid th.dbw-rownum{cursor:default}
.dbw-grid th.dbw-rownum:hover{background:var(--dbw-listhover)}
.dbw-grid-toast{position:absolute;right:16px;bottom:18px;z-index:5;max-width:60%;padding:5px 10px;border-radius:4px;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);box-shadow:0 4px 14px rgba(0,0,0,.2);color:var(--dbw-text);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
.dbw-grid-toast.bad{color:var(--dbw-danger);border-color:var(--dbw-danger)}

/* ── 列筛选弹层（Excel 式值清单 + 自定义条件，复刻 SqlResultGrid.FilterPopupAdorner）── */
.dbw-fp{position:absolute;z-index:6;display:flex;flex-direction:column;width:320px;max-width:calc(100% - 8px);max-height:calc(100% - 8px);background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:4px;box-shadow:0 4px 14px rgba(0,0,0,.18);font-size:12px;color:var(--dbw-text);outline:none}
.dbw-fp-cond{display:flex;align-items:center;padding:5px 8px 6px;flex:none;min-width:0}
.dbw-fp-opbtn{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:96px;max-width:136px;height:24px;padding:0 6px 0 8px;background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:3px;color:var(--dbw-text);font-size:12px;cursor:pointer;flex:none}
.dbw-fp-opbtn:hover{background:var(--dbw-listhover)}
.dbw-fp-optext{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-fp-optext.on{color:var(--dbw-accent)}
.dbw-fp-inputwrap{position:relative;flex:1;min-width:52px;height:24px}
.dbw-fp-input{width:100%;height:24px;box-sizing:border-box;background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:3px;color:var(--dbw-text);font-size:12px;padding:0 6px 0 7px;outline:none}
.dbw-fp-input:focus{border-color:var(--dbw-accent)}
.dbw-fp-input::placeholder{color:var(--dbw-text3)}
.dbw-fp-and{flex:none;color:var(--dbw-text3);font-size:12px;padding:0 5px}
.dbw-fp-novalue{flex:1;color:var(--dbw-text3);font-size:12px;padding-left:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-fp-texthint{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:1px 10px 4px;border-bottom:1px solid var(--dbw-divider);flex:none;color:var(--dbw-text3);font-size:11px;white-space:nowrap}
.dbw-fp-check{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--dbw-text);cursor:pointer;min-width:0;white-space:nowrap}
.dbw-fp-checkbox{display:flex;align-items:center;justify-content:center;width:13px;height:13px;border:1px solid var(--dbw-inputborder);border-radius:2px;background:var(--dbw-input);flex:none;color:#fff}
.dbw-fp-checkbox.on{background:var(--dbw-accent);border-color:var(--dbw-accent)}
.dbw-fp-checkbox svg{width:11px;height:11px}
.dbw-fp-searchrow{display:flex;align-items:center;flex:none;margin:0 8px 6px;border:1px solid var(--dbw-inputborder);border-radius:3px;background:var(--dbw-sub);color:var(--dbw-text2);padding-left:8px;cursor:text}
.dbw-fp-searchrow:hover{border-color:var(--dbw-text3)}
.dbw-fp-searchrow:focus-within{border-color:var(--dbw-accent);background:var(--dbw-input)}
.dbw-fp-searchrow>svg{flex:none}
.dbw-fp-search{flex:1;min-width:0;height:30px;border:none;background:transparent;color:var(--dbw-text);font-size:12px;padding:0 10px 0 6px;outline:none}
.dbw-fp-search::placeholder{color:var(--dbw-text2)}
.dbw-fp-all{flex:none;border-bottom:1px solid var(--dbw-divider);padding:4px 10px}
.dbw-fp-list{overflow:auto;min-height:40px;max-height:260px;flex:1 1 auto}
.dbw-fp-listspace{position:relative}
.dbw-fp-item{position:absolute;left:0;right:0;height:24px;display:flex;align-items:center;gap:6px;padding:0 10px;box-sizing:border-box;cursor:pointer;font-size:12px}
.dbw-fp-item:hover{background:var(--dbw-listhover)}
.dbw-fp-item-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-fp-item-count{flex:none;color:var(--dbw-text3);font-size:11px}
.dbw-fp-footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--dbw-divider);padding:2px 10px;flex:none;font-size:11px;color:var(--dbw-text3)}
.dbw-fp-clear{background:none;border:none;padding:3px 4px;color:var(--dbw-accent);font-size:12px;cursor:pointer;border-radius:3px}
.dbw-fp-clear:hover{background:var(--dbw-listhover)}
/* 算子清单手风琴：铺在条件区以下，弹层总高不额外膨胀 */
.dbw-fp-ops{position:absolute;left:4px;right:4px;top:35px;max-height:308px;overflow:auto;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:4px;box-shadow:0 4px 10px rgba(0,0,0,.16);z-index:2;padding:2px 0 4px}
.dbw-fp-opgroup{font-size:11px;color:var(--dbw-text3);padding:2px 10px;margin-top:7px}
.dbw-fp-ops>div:first-child .dbw-fp-opgroup{margin-top:2px}
.dbw-fp-oprow{display:flex;align-items:center;margin:0 4px;padding:5px 8px 5px 5px;border-radius:3px;cursor:pointer;font-size:12px}
.dbw-fp-oprow:hover{background:var(--dbw-listhover)}
.dbw-fp-opcheck{width:17px;flex:none;display:flex;align-items:center;color:var(--dbw-accent)}
.dbw-fp-oplabel{color:var(--dbw-text)}
.dbw-fp-oplabel.on{color:var(--dbw-accent)}
.dbw-error-pre{margin:0;padding:10px;white-space:pre-wrap;font-family:'Cascadia Mono',Consolas,monospace;font-size:12px;color:var(--dbw-danger)}
.dbw-msg-list{padding:6px 0;font-family:'Cascadia Mono',Consolas,monospace;font-size:12px;color:var(--dbw-text)}
.dbw-msg-row{display:flex;align-items:flex-start;line-height:18px}
.dbw-msg-time{flex:none;width:100px;padding:0 8px 0 10px;box-sizing:border-box;color:var(--dbw-text2);white-space:nowrap}
.dbw-msg-text{flex:1;min-width:0;padding-right:10px;white-space:pre-wrap;overflow-wrap:anywhere}
.dbw-msg-text.err{color:var(--dbw-danger)}

/* ── 执行计划（LegacySQL SqlPlanGraph.cs 复刻）── */
.dbw-root{
  --dbw-pl-tip:#FFFFE1; --dbw-pl-tip2:#FFF7CC;
  --dbw-pl-recommend:#F4F4F4; --dbw-pl-recommendbd:#DDDDDD;
  --dbw-pl-impact:#E6F4E6; --dbw-pl-impactfg:#008000;
  --dbw-pl-mono:Consolas,'Courier New',monospace;
}
@media (prefers-color-scheme: dark){
  .dbw-root{
    --dbw-pl-tip:var(--dbw-card); --dbw-pl-tip2:var(--dbw-sub);
    --dbw-pl-recommend:#333333; --dbw-pl-recommendbd:rgba(255,255,255,.14);
    --dbw-pl-impact:rgba(63,185,80,.16); --dbw-pl-impactfg:var(--dbw-green);
  }
}
/* 执行计划视图保持 N6 之前的配色：白卡/浅灰头/蓝强调/黄详情浮层/绿 impact。
   浮层 portal 到主题根，故与 .dbw-pl 一起作用。 */
@media (prefers-color-scheme: light){
  .dbw-pl,.dbw-pl-tip,.dbw-pl-idxtip,.dbw-pl-fullback{
    --dbw-accent:#005FB8;
    --dbw-accent-soft:rgba(0,95,184,.12);
    --dbw-text:#3B3B3B;
    --dbw-text2:#616161;
    --dbw-text3:#767676;
    --dbw-card:#FFFFFF;
    --dbw-sub:#F8F8F8;
    --dbw-input:#FFFFFF;
    --dbw-divider:#E5E5E5;
    --dbw-cardborder:#E5E5E5;
    --dbw-inputborder:#CECECE;
    --dbw-listhover:#F2F2F2;
    --dbw-listsel:#E8E8E8;
    --dbw-tablehead:#F2F2F2;
    --dbw-danger:#CD3131;
    --dbw-green:#1A7F37;
    --dbw-warn:#B45309;
    --dbw-sel:#ADD6FF;
    --dbw-caret:#3B3B3B;
  }
}
.dbw-pl{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dbw-card)}
.dbw-pl-top{display:flex;align-items:center;gap:2px;padding:4px 4px 2px 8px;flex:none;min-width:0}
.dbw-pl-topbtn{flex:none;font-size:11px;color:var(--dbw-text2);background:transparent;border:1px solid var(--dbw-cardborder);border-radius:4px;padding:1px 5px;cursor:pointer;line-height:1.5;white-space:nowrap}
.dbw-pl-topbtn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-pl-status{margin-left:4px;flex:1;min-width:0;font-size:11px;color:var(--dbw-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-scroll{flex:1;overflow:auto;min-height:0;position:relative}
.dbw-pl-stack{display:flex;flex-direction:column;min-height:100%}
.dbw-pl-tree{flex:1;overflow:auto;margin:0;padding:6px 8px;min-height:0;font-family:var(--dbw-pl-mono);font-size:12px;line-height:1.45;white-space:pre;color:var(--dbw-text);background:transparent}
.dbw-pl-view{display:flex;flex-direction:row;min-width:0;position:relative;background:transparent}
.dbw-pl-left{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.dbw-pl-header{flex:none;background:var(--dbw-sub);border-bottom:1px solid var(--dbw-divider);min-width:0}
.dbw-pl-headcontent{padding:6px 8px 7px;min-width:0}
.dbw-pl-qcost{font-size:12px;font-weight:600;color:var(--dbw-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:4px}
.dbw-pl-queryrow{display:flex;align-items:center;border-top:1px solid var(--dbw-divider);padding-top:4px;min-width:0}
.dbw-pl-query{flex:1;min-width:0;font-family:var(--dbw-pl-mono);font-size:12px;line-height:17px;white-space:pre;overflow:hidden;text-overflow:ellipsis;color:var(--dbw-text)}
.dbw-pl-queryactions{display:flex;align-items:center;margin-left:4px;flex:none}
.dbw-pl-qbtn{width:20px;height:20px;border:none;border-radius:4px;background:transparent;color:var(--dbw-text2);font-size:12px;line-height:1;cursor:pointer;padding:0;margin-left:2px}
.dbw-pl-qbtn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-pl-mi{display:flex;align-items:center;min-width:0;background:var(--dbw-pl-recommend);border:1px solid var(--dbw-pl-recommendbd);border-radius:4px;padding:2px 6px;margin-top:4px;cursor:pointer}
.dbw-pl-mi:hover{border-color:var(--dbw-inputborder)}
.dbw-pl-miicon{font-size:11px;flex:none;line-height:1}
.dbw-pl-mititle{font-size:12px;font-weight:600;color:var(--dbw-text);margin:0 6px 0 4px;flex:none}
.dbw-pl-miimpact{font-size:11px;color:var(--dbw-pl-impactfg);background:var(--dbw-pl-impact);border-radius:3px;padding:0 4px;margin-right:6px;flex:none}
.dbw-pl-miscript{font-size:11.5px;color:var(--dbw-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px;flex:1;min-width:0}
.dbw-pl-body{display:flex;flex:1 1 auto;min-height:0;min-width:0;position:relative}
.dbw-pl-host{position:relative;overflow:hidden;min-width:0;min-height:260px;background:transparent;cursor:grab;touch-action:none}
.dbw-pl-host:active{cursor:grabbing}
.dbw-pl-canvas{position:absolute;left:0;top:0;transform-origin:0 0}
.dbw-pl-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.dbw-pl-node{position:absolute;width:80px;height:80px;background:transparent;cursor:pointer;outline:none}
.dbw-pl-node:focus-visible{outline:1px solid var(--dbw-accent);outline-offset:2px}
.dbw-pl-cost{position:absolute;left:0;top:0;width:80px;box-sizing:border-box;padding:1px 8px 0;font-family:var(--dbw-pl-mono);font-size:10px;color:var(--dbw-text);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-iconhost{position:absolute;left:25px;top:17px;width:30px;height:30px;border-radius:4px;display:flex;align-items:center;justify-content:center;color:var(--dbw-text);background:transparent}
.dbw-pl-iconhost:hover{background:var(--dbw-listhover)}
.dbw-pl-icon{display:block}
.dbw-pl-label{position:absolute;height:14px;font-family:var(--dbw-pl-mono);font-size:10px;line-height:14px;color:var(--dbw-text);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-badge{position:absolute;width:12px;height:12px;font-size:11px;line-height:12px;text-align:center;font-family:'Segoe UI Symbol',sans-serif}
.dbw-pl-badge.warning{color:#E0A800}
.dbw-pl-badge.critical{color:#E04040}
.dbw-pl-badge.parallel{color:#4A5CB7}
.dbw-pl-collapse{position:absolute;left:66px;top:0;width:14px;height:14px;padding:0;border:none;background:transparent;color:var(--dbw-text2);cursor:pointer;display:flex;align-items:center;justify-content:center}
.dbw-pl-collapse:hover{color:var(--dbw-text)}
.dbw-pl-ring{position:absolute;border:1px solid var(--dbw-accent);box-sizing:border-box;pointer-events:none}
.dbw-pl-ring.hl{border-color:var(--dbw-danger)}
.dbw-pl-rowcountwrap{position:absolute;right:0;top:50%;transform:translateY(-50%);background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:8px;padding:0 5px;min-width:36px;box-sizing:border-box;text-align:center;cursor:pointer}
.dbw-pl-rowcount{font-family:var(--dbw-pl-mono);font-size:10px;color:var(--dbw-text);line-height:14px;white-space:nowrap}
.dbw-pl-toolband{width:35px;flex:none;align-self:stretch;overflow:hidden;position:relative;display:flex;justify-content:center;align-items:flex-start;background:var(--dbw-sub)}
.dbw-pl-toolitems{display:flex;flex-direction:column;align-items:center;width:35px;margin-top:2px;transform-origin:top center}
.dbw-pl-tbtn{width:32px;height:32px;flex:none;border:none;background:transparent;color:var(--dbw-text);font-size:14px;line-height:1;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center}
.dbw-pl-tbtn:hover{background:var(--dbw-listhover)}
.dbw-pl-tbtn.on{background:var(--dbw-accent-soft)}
.dbw-pl-tdiv{width:29px;height:1px;background:var(--dbw-divider);margin:2px 3px;flex:none}
.dbw-pl-panel{position:absolute;top:4px;right:4px;z-index:6;display:flex;align-items:center;gap:2px;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);padding:3px;max-width:560px}
.dbw-pl-zinput{width:60px;font-size:12px;padding:1px 3px;box-sizing:border-box;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder)}
.dbw-pl-zsuffix{font-size:12px;color:var(--dbw-text2)}
.dbw-pl-hbtn{border:1px solid var(--dbw-cardborder);border-radius:4px;background:transparent;color:var(--dbw-text2);font-size:11px;padding:1px 5px;line-height:1.4;cursor:pointer;white-space:nowrap}
.dbw-pl-hbtn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-pl-fprop{width:200px;font-size:11.5px;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder);padding:1px 2px}
.dbw-pl-fcmp{width:88px;font-size:11.5px;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder);padding:1px 2px}
.dbw-pl-fvalue{width:120px;font-size:11.5px;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder);padding:1px 3px;box-sizing:border-box}
.dbw-pl-fcount{font-size:11px;color:var(--dbw-text2);margin:0 4px;white-space:nowrap}
.dbw-pl-hlabel{font-size:11.5px;color:var(--dbw-text);margin-right:4px;white-space:nowrap}
.dbw-pl-hselect{width:220px;font-size:11.5px;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder);padding:1px 2px}
.dbw-pl-tip{position:fixed;z-index:9999;width:520px;max-height:620px;overflow:auto;background:var(--dbw-pl-tip);border:1px solid var(--dbw-cardborder);border-radius:4px;box-shadow:0 4px 16px rgba(0,0,0,.18);font-size:11.5px;color:var(--dbw-text)}
.dbw-pl-tiphead{padding:3px 6px;background:var(--dbw-pl-tip);position:sticky;top:0;z-index:1}
.dbw-pl-tiptitles{padding-right:22px;text-align:center}
.dbw-pl-tiptitle{font-family:var(--dbw-pl-mono);font-size:12px;font-weight:600;color:var(--dbw-text);white-space:pre-wrap;word-break:break-word}
/* 索引名（节点标签 / tooltip / 属性面板）：虚下划线提示可悬停查看定义 */
.dbw-pl-idxname{cursor:help;text-decoration:underline dotted;text-decoration-color:var(--dbw-text3);text-underline-offset:2px}
.dbw-pl-idxname:hover{color:var(--dbw-accent);text-decoration-color:currentColor}
.dbw-pl-idxtip{position:fixed;z-index:10002;max-width:560px;padding:5px 8px 6px;background:var(--dbw-pl-tip);border:1px solid var(--dbw-cardborder);border-radius:4px;box-shadow:0 4px 16px rgba(0,0,0,.18);font-size:11.5px;line-height:1.45;color:var(--dbw-text);white-space:pre-wrap;word-break:break-word;pointer-events:none}
.dbw-pl-idxtip.error{color:var(--dbw-danger)}
.dbw-pl-idxtiphead{font-weight:600;color:var(--dbw-text2);margin-bottom:2px}
.dbw-pl-idxtiptext{font-family:var(--dbw-pl-mono);font-size:11px;color:var(--dbw-text)}
.dbw-pl-idxloading{color:var(--dbw-text2)}
.dbw-pl-tipx{position:absolute;right:6px;top:3px;width:22px;height:20px;border:none;border-radius:2px;background:transparent;color:var(--dbw-text2);font-size:10px;cursor:pointer;padding:0}
.dbw-pl-tipx:hover{background:var(--dbw-listhover)}
.dbw-pl-tipbody{padding:0 6px 4px}
.dbw-pl-tipdesc{font-size:11.5px;color:var(--dbw-text2);margin-bottom:3px;max-height:60px;overflow:hidden;text-overflow:ellipsis;overflow-wrap:anywhere}
.dbw-pl-tiprow{display:grid;grid-template-columns:2.6fr 2.4fr;gap:8px;padding:1px 0}
.dbw-pl-tipname{font-size:11.5px;font-weight:600;color:var(--dbw-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dbw-pl-tipval{font-size:11.5px;color:var(--dbw-text);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dbw-pl-tipval.sql{font-family:var(--dbw-pl-mono);text-align:left;white-space:pre-wrap;word-break:break-word}
.dbw-pl-tipsep{height:1px;background:var(--dbw-divider);opacity:.6}
.dbw-pl-tipfoot{margin-top:2px}
.dbw-pl-tipfname{font-size:11.5px;font-weight:600;color:var(--dbw-text)}
.dbw-pl-tipfval{font-family:var(--dbw-pl-mono);font-size:11px;color:var(--dbw-text2);white-space:pre-wrap;word-break:break-word}
.dbw-pl-splitter{width:5px;flex:none;cursor:col-resize;background:transparent;touch-action:none}
.dbw-pl-props{flex:none;display:flex;flex-direction:column;min-height:0;min-width:295px;background:var(--dbw-card);overflow:hidden}
.dbw-pl-propshead{position:relative;display:flex;align-items:center;justify-content:center;padding:3px 4px;flex:none}
.dbw-pl-propsheadtitle{font-size:13px;font-weight:600;color:var(--dbw-text)}
.dbw-pl-propsx{position:absolute;right:4px;top:3px;width:22px;height:20px;border:none;border-radius:2px;background:transparent;color:var(--dbw-text2);font-size:10px;cursor:pointer;padding:0}
.dbw-pl-propsx:hover{background:var(--dbw-listhover)}
.dbw-pl-propsname{padding:2px 10px;flex:none;font-family:var(--dbw-pl-mono);font-size:12px;font-weight:600;color:var(--dbw-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-propstools{display:flex;align-items:center;padding:2px 4px;flex:none;min-width:0}
.dbw-pl-ptool{width:24px;height:22px;flex:none;border:none;background:transparent;color:var(--dbw-text);font-size:11px;cursor:pointer;padding:0;line-height:1}
.dbw-pl-ptool:hover{background:var(--dbw-listhover)}
.dbw-pl-propsfilter{flex:1;min-width:110px;margin-left:2px;font-size:11px;background:var(--dbw-input);color:var(--dbw-text);border:1px solid var(--dbw-inputborder);padding:1px 3px;box-sizing:border-box}
.dbw-pl-propscols{display:grid;grid-template-columns:170px 1fr;flex:none;border-bottom:1px solid var(--dbw-divider)}
.dbw-pl-propscols span{font-size:12px;font-weight:600;color:var(--dbw-text2);padding:2px 8px}
.dbw-pl-propslist{flex:1;overflow:auto;min-height:0}
.dbw-pl-proprow{display:grid;grid-template-columns:170px 1fr;min-width:0;background:transparent}
.dbw-pl-proprow.grp{background:var(--dbw-pl-recommend)}
.dbw-pl-propnamecell{display:flex;align-items:center;min-width:0;padding:1px 4px 1px 0;box-sizing:border-box}
.dbw-pl-chev{width:16px;height:16px;flex:none;border:none;background:transparent;color:var(--dbw-text);font-size:10px;cursor:pointer;padding:0;line-height:1;text-align:left}
.dbw-pl-chevsp{width:16px;flex:none}
.dbw-pl-propname{font-size:11.5px;color:var(--dbw-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-propname.grp{font-weight:600}
.dbw-pl-propvalcell{position:relative;display:flex;align-items:center;min-width:0;padding:1px 8px 1px 4px}
.dbw-pl-propvalue{flex:1;min-width:0;font-family:var(--dbw-pl-mono);font-size:11px;color:var(--dbw-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-pl-propmore{position:absolute;right:2px;top:1px;width:18px;height:16px;opacity:0;border:none;background:var(--dbw-card);color:var(--dbw-text2);font-size:11px;line-height:1;padding:0;cursor:pointer}
.dbw-pl-proprow:hover .dbw-pl-propmore{opacity:1}
.dbw-pl-propsnone{padding:6px 8px;font-size:11px;color:var(--dbw-text3)}
.dbw-pl-fullback{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:transparent}
.dbw-pl-fullbox{margin:0;max-width:560px;max-height:420px;overflow:auto;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);padding:8px;font-family:var(--dbw-pl-mono);font-size:11.5px;white-space:pre-wrap;word-break:break-word;color:var(--dbw-text);box-shadow:0 8px 24px rgba(0,0,0,.22)}
.dbw-pl-trunc{flex:none;padding:4px 8px 8px;font-size:11px;color:var(--dbw-text3)}
.dbw-pl-empty{padding:12px;font-size:12px;color:var(--dbw-text2)}
.dbw-pl-tok-kw{color:var(--dbw-hl-key);font-weight:600}
.dbw-pl-tok-com{color:var(--dbw-hl-comment);font-style:italic}
.dbw-pl-tok-str{color:var(--dbw-hl-string)}
.dbw-pl-tok-num{color:var(--dbw-text)}
.dbw-pl-tok-brk{color:var(--dbw-text)}
.dbw-pl-tok-fn{color:var(--dbw-hl-sysfunc)}
.dbw-pl-tok-sysobj{color:var(--dbw-hl-sysobj)}
.dbw-pl-tok-proc{color:var(--dbw-hl-sysproc)}
.dbw-pl-tok-op{color:var(--dbw-hl-op)}
.dbw-pl-tok-nl{color:var(--dbw-text3)}

/* ── 状态条（常驻，24px）── */
.dbw-statusbar{display:flex;align-items:center;gap:10px;height:24px;flex:none;padding:0 10px;background:var(--dbw-strip);border-top:1px solid var(--dbw-divider);color:var(--dbw-text3);font-size:11px;min-width:0}
.dbw-statusbar .dbw-st-grow{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-statusbar .dbw-st-running{flex:none;white-space:nowrap;font-variant-numeric:tabular-nums}
.dbw-statusbar .dbw-st-ok{color:var(--dbw-green)}
.dbw-statusbar .dbw-st-err{color:var(--dbw-danger)}

/* ── 页签独立连接下拉（命令栏：★服务器▾ · 库▾）── */
.dbw-tab-err{color:var(--dbw-warn);font-size:10px;line-height:1}
.dbw-editor-host[data-hidden='1']{display:none}

/* ── 页签连接管理下拉（复刻原版）── */
.dbw-cdropdown{position:relative;min-width:0}
.dbw-pill-conn{display:flex;align-items:center;flex:none;color:var(--dbw-text3)}
.dbw-pill-conn[data-state='on']{color:var(--dbw-green)}
.dbw-pill-conn[data-state='broken']{color:var(--dbw-danger)}
.dbw-pill-conn svg{width:12px;height:12px;display:block}
.dbw-pill-arrow{display:flex;align-items:center;flex:none;color:var(--dbw-text3)}
.dbw-pill-arrow svg{width:11px;height:11px;display:block}
.dbw-cdd-panel{position:absolute;top:calc(100% + 4px);left:0;width:300px;max-height:420px;overflow:auto;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);z-index:600;padding:4px 0}
.dbw-cdd-dbpanel{width:220px;max-height:320px}
.dbw-cdd-list{display:flex;flex-direction:column}
.dbw-cdd-row,.dbw-cdd-action{display:flex;align-items:center;gap:6px;padding:5px 12px;cursor:pointer;font-size:12px;color:var(--dbw-text);white-space:nowrap}
.dbw-cdd-row:hover,.dbw-cdd-action:hover{background:var(--dbw-listhover)}
.dbw-cdd-star{display:flex;align-items:center;color:var(--dbw-text3);width:16px}
.dbw-cdd-star svg{width:12px;height:12px;display:block}
.dbw-cdd-star[data-on='1']{color:var(--dbw-text2)}
.dbw-cdd-empty{padding:6px 12px;color:var(--dbw-text3);font-size:12px}
.dbw-cdd-sep{height:1px;background:var(--dbw-divider);margin:4px 0}
.dbw-cdd-action[data-red='1']{color:var(--dbw-danger)}
.dbw-cdd-tabshead{display:flex;justify-content:space-between;align-items:center;padding:4px 12px;color:var(--dbw-text3);font-size:11px}
.dbw-cdd-alldisc{cursor:pointer;color:var(--dbw-text2)}
.dbw-cdd-alldisc:hover{color:var(--dbw-danger)}
.dbw-cdd-tablist{display:flex;flex-direction:column}
.dbw-cdd-tab{display:flex;align-items:center;gap:6px;padding:4px 12px;cursor:pointer;font-size:12px;color:var(--dbw-text);white-space:nowrap}
.dbw-cdd-tab:hover{background:var(--dbw-listhover)}
.dbw-cdd-tabtitle{flex:none;min-width:56px}
.dbw-cdd-tabstate{color:var(--dbw-text3);overflow:hidden;text-overflow:ellipsis}
.dbw-cdd-tabstate[data-on='1']{color:var(--dbw-text2)}
.dbw-cdd-reconn{display:flex;align-items:center;margin-left:auto;color:var(--dbw-text3);padding:0 4px;border-radius:3px}
.dbw-cdd-reconn svg{width:13px;height:13px;display:block}
.dbw-cdd-reconn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}

/* ── 结果区底部（筛选/行数/CSV/XLSX）── */
.dbw-results-foot{display:flex;align-items:center;gap:8px;height:28px;flex:none;padding:0 8px;border-top:1px solid var(--dbw-divider);background:var(--dbw-strip)}
.dbw-gridfilter{flex:none;width:140px;height:20px;background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:3px;color:var(--dbw-text);font-size:12px;padding:0 6px}
.dbw-st-count{flex:none;color:var(--dbw-text3)}
.dbw-st-count.on{color:var(--dbw-text2)}
/* 生效中的列筛选 chips（状态条）：点 × 只清这一列 */
.dbw-fp-link{flex:none;background:none;border:none;color:var(--dbw-accent);font-size:11px;cursor:pointer;padding:1px 3px;border-radius:3px}
.dbw-fp-link:hover{background:var(--dbw-listhover)}
.dbw-fchips{display:flex;align-items:center;gap:4px;min-width:0;overflow:hidden;flex:0 1 auto}
.dbw-fchip{display:flex;align-items:center;min-width:0;max-width:220px;flex:0 1 auto;background:var(--dbw-accent-soft);border-radius:9px;padding:1px 3px 1px 8px;color:var(--dbw-accent);font-size:11px;cursor:default;white-space:nowrap}
.dbw-fchip-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-fchip-x{flex:none;display:flex;align-items:center;justify-content:center;width:14px;height:14px;margin-left:3px;border:none;border-radius:50%;background:transparent;color:var(--dbw-accent);cursor:pointer;padding:0}
.dbw-fchip-x:hover{background:var(--dbw-listhover)}
.dbw-rowcount{color:var(--dbw-text3);font-size:11px}
.dbw-footbtn{background:transparent;border:1px solid var(--dbw-cardborder);border-radius:3px;color:var(--dbw-text2);font-size:11px;padding:1px 8px;cursor:pointer}
.dbw-footbtn:hover:not(:disabled){background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-footbtn:disabled{opacity:.4;cursor:default}

/* ── 左栏（SQL SERVER 连接面板）── */
.dbw-left-inner{display:flex;flex-direction:column;height:100%;min-height:0;width:100%;overflow:hidden;position:relative}
.dbw-left-head{display:flex;align-items:center;gap:6px;height:30px;flex:none;padding:0 8px;background:var(--dbw-strip);border-bottom:1px solid var(--dbw-divider)}
.dbw-left-title{font-size:12px;font-weight:600;color:var(--dbw-text);letter-spacing:.5px;flex:1}
.dbw-left-headbtns{display:flex;gap:2px}
.dbw-left-headbtns .dbw-mini{display:flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0}
.dbw-left-headbtns .dbw-mini svg{width:16px;height:16px;display:block}
.dbw-srvname{color:var(--dbw-text);font-weight:600}
.dbw-node.server>.dbw-row .dbw-tw{color:var(--dbw-accent)}
.dbw-history{flex:none;height:190px;display:flex;flex-direction:column;border-top:1px solid var(--dbw-divider);min-height:0}
.dbw-history-head{display:flex;align-items:center;gap:4px;height:24px;flex:none;padding:0 8px;color:var(--dbw-text2);font-size:12px}
.dbw-history-count{color:var(--dbw-text3);font-size:11px}
.dbw-history-body{flex:1;overflow:auto;min-height:0}
.dbw-hrow{display:flex;align-items:center;gap:6px;height:22px;padding:0 8px;cursor:pointer;white-space:nowrap;overflow:hidden}
.dbw-hrow:hover{background:var(--dbw-listhover)}
.dbw-hicon{width:14px;flex:none;text-align:center;font-size:11px}
.dbw-hicon[data-ok='1']{color:var(--dbw-green)}
.dbw-hicon[data-ok='0']{color:var(--dbw-danger)}
.dbw-htime{color:var(--dbw-text3);font-size:11px;flex:none}
.dbw-hsql{color:var(--dbw-text2);font-size:12px;overflow:hidden;text-overflow:ellipsis}
.dbw-settings-row{flex:none;height:30px;display:flex;align-items:center;padding:0 8px;border-top:1px solid var(--dbw-divider)}
.dbw-settings-btn{display:flex;align-items:center;gap:6px;background:transparent;border:none;color:var(--dbw-text2);font-size:12px;cursor:pointer;padding:4px 8px;border-radius:4px}
.dbw-settings-btn:hover{background:var(--dbw-listhover);color:var(--dbw-text)}

/* ── 审批卡 ── */
.dbw-approve{flex:none;border-bottom:1px solid var(--dbw-danger);background:rgba(205,49,49,.06);padding:6px 10px;display:flex;flex-direction:column;gap:6px}
.dbw-approve-card{border:1px solid var(--dbw-danger);border-radius:6px;padding:8px}
.dbw-approve-title{font-size:12px;color:var(--dbw-danger);margin-bottom:6px;font-weight:600}
.dbw-approve-sql{margin:0 0 8px;max-height:140px;overflow:auto;white-space:pre-wrap;font-family:'Cascadia Mono',Consolas,monospace;font-size:12px;color:var(--dbw-text);background:var(--dbw-sub);padding:6px;border-radius:4px}
.dbw-approve-actions{display:flex;gap:8px}
/* 原生审批卡（聊天输入区）内的脚本块：不在 .dbw-root 内，无 --dbw-* 令牌，用中性半透明底 */
.dbw-approval-sql{margin:0;padding:8px 10px;max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:'Cascadia Mono',Consolas,monospace;font-size:12px;line-height:1.6;color:inherit;background:rgba(128,128,128,.1);border-radius:8px}

/* ── 按钮（命令栏文字钮少用；对话框用）── */
.dbw-btn{background:var(--dbw-card);color:var(--dbw-text);border:1px solid var(--dbw-cardborder);border-radius:4px;padding:4px 12px;font-size:12px;cursor:pointer;white-space:nowrap}
.dbw-btn:hover:not(:disabled){background:var(--dbw-listhover)}
.dbw-btn:disabled{opacity:.45;cursor:default}
.dbw-btn.primary{background:var(--dbw-accent);border-color:var(--dbw-accent);color:#fff}
.dbw-btn.primary:hover:not(:disabled){filter:brightness(1.1)}
.dbw-btn.danger{color:var(--dbw-danger);border-color:var(--dbw-danger)}

/* ── 对话框（portal 到 body：mask 带 .dbw-theme，主题令牌随投影一起生效）── */
.dbw-modal-mask{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;z-index:1000}
.dbw-modal{background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:8px;padding:18px;width:380px;max-height:calc(100vh - 48px);overflow-y:auto;box-shadow:0 8px 32px rgba(0,0,0,.35);color:var(--dbw-text);scrollbar-width:thin;scrollbar-color:var(--dbw-cardborder) transparent}
.dbw-modal::-webkit-scrollbar{width:10px}
.dbw-modal::-webkit-scrollbar-track{background:transparent}
.dbw-modal::-webkit-scrollbar-thumb{background-color:var(--dbw-cardborder);border-radius:5px;border:2px solid transparent;background-clip:padding-box;min-height:40px}
.dbw-modal::-webkit-scrollbar-thumb:hover{background-color:var(--dbw-text3)}
.dbw-modal-title{font-size:14px;font-weight:600;margin-bottom:14px;color:var(--dbw-text)}
.dbw-field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;font-size:12px}
.dbw-field span{color:var(--dbw-text2)}
.dbw-field input,.dbw-field select{background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:4px;color:var(--dbw-text);padding:6px 8px;font-size:12px;font-family:inherit}
.dbw-field input:focus,.dbw-field select:focus{outline:none;border-color:var(--dbw-accent)}
.dbw-field select:disabled{opacity:.55;cursor:not-allowed}
.dbw-field-row{display:flex;gap:6px;align-items:center}
.dbw-field-row input{flex:1;min-width:0}
.dbw-field-check{display:flex;gap:6px;align-items:center;cursor:pointer}
.dbw-field-check input[type=checkbox]{margin:0;accent-color:var(--dbw-accent)}
.dbw-field-err{color:var(--dbw-danger);font-size:11px}
.dbw-conn-result{font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-all;margin:2px 0 4px}
.dbw-conn-result[data-ok='1']{color:var(--dbw-green)}
.dbw-conn-result[data-ok='0']{color:var(--dbw-danger)}
.dbw-export{width:420px}
.dbw-export-ext{color:var(--dbw-text3);font-size:12px;flex:none;min-width:36px}
.dbw-export-hint{font-size:11px;color:var(--dbw-text3);margin-top:2px}
/* 打开 SQL：导出对话框同款布局 + 目录内 .sql 列表（点选填文件名，双击直接打开） */
.dbw-open{width:460px}
.dbw-open-list{margin:2px 0 10px;border:1px solid var(--dbw-inputborder);border-radius:4px;background:var(--dbw-input);min-height:132px;max-height:204px;overflow-y:auto;padding:3px;box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--dbw-cardborder) transparent}
.dbw-open-list::-webkit-scrollbar{width:10px}
.dbw-open-list::-webkit-scrollbar-track{background:transparent}
.dbw-open-list::-webkit-scrollbar-thumb{background-color:var(--dbw-cardborder);border-radius:5px;border:2px solid transparent;background-clip:padding-box;min-height:40px}
.dbw-open-list::-webkit-scrollbar-thumb:hover{background-color:var(--dbw-text3)}
.dbw-open-item{display:flex;align-items:center;gap:8px;width:100%;height:24px;padding:0 8px;border:none;border-radius:3px;background:transparent;color:var(--dbw-text);font-size:12px;text-align:left;cursor:pointer;box-sizing:border-box}
.dbw-open-item:hover{background:var(--dbw-listhover)}
.dbw-open-item[data-active='1']{background:var(--dbw-listsel)}
.dbw-open-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:'Cascadia Mono',Consolas,monospace}
.dbw-open-meta{flex:none;color:var(--dbw-text3);font-size:11px}
.dbw-open-empty{padding:8px;color:var(--dbw-text3);font-size:12px;line-height:1.6}
.dbw-open-err{color:var(--dbw-danger)}
.dbw-open-note{color:var(--dbw-warn)}
.dbw-open-warn{color:var(--dbw-warn)}
.dbw-open-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:2px}
.dbw-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px;align-items:center}
.dbw-modal-msg{font-size:12px;color:var(--dbw-text2);line-height:1.7;white-space:pre-wrap;margin-bottom:4px}
.dbw-modal .dbw-btn{background:var(--dbw-listhover);border-color:var(--dbw-cardborder);color:var(--dbw-text)}
.dbw-modal .dbw-btn:hover:not(:disabled){background:var(--dbw-listsel)}
.dbw-modal .dbw-btn.primary{background:var(--dbw-accent);border-color:var(--dbw-accent);color:#fff}
.dbw-modal .dbw-btn.danger{background:transparent;border-color:var(--dbw-danger);color:var(--dbw-danger)}

/* ── CodeMirror 主题（跟随令牌）── */
.dbw-root .cm-editor{height:100%;background:var(--dbw-card);color:var(--dbw-text)}
.dbw-root .cm-editor.cm-focused{outline:none}
.dbw-root .cm-scroller{font-family:var(--dbw-editor-font,'Cascadia Mono',Consolas,'Courier New',monospace);font-size:var(--dbw-editor-size,13px);line-height:1.5;overflow:auto}
.dbw-root .cm-content{caret-color:var(--dbw-caret)}
.dbw-root .cm-gutters{background:var(--dbw-card);color:var(--dbw-lineno);border:none;border-right:1px solid var(--dbw-divider);user-select:none}
.dbw-root .cm-activeLine{background:var(--dbw-linehl)}
.dbw-root .cm-activeLineGutter{background:var(--dbw-linehl);color:var(--dbw-linenoactive)}
.dbw-root .cm-selectionBackground,.dbw-root.cm-editor .cm-selectionBackground{background:var(--dbw-sel)!important}
.dbw-root .cm-cursor{border-left-color:var(--dbw-caret);border-left-width:2px}
.dbw-root .cm-tooltip{background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:8px;color:var(--dbw-text);box-shadow:0 6px 24px rgba(0,0,0,.3);max-height:none!important}
/* 补全弹窗 = LegacySQL SqlCompletionPopup 像素级复刻（WPF 探针实测：行高 24.64、
   徽标 22×13.34、列表上限 272+外框 8、无阴影）。卡片 1px InputBorderStrong #CECECE、
   8px 圆角、内衬 6/2；行内 15px 内距 → 徽标起点 18px，标题紧跟徽标之后。 */
.dbw-root .cm-tooltip.cm-tooltip-autocomplete{background:var(--dbw-card);border:1px solid var(--dbw-inputborder);border-radius:8px;color:var(--dbw-text);box-shadow:none;overflow:hidden}
.dbw-root .cm-tooltip.cm-tooltip-autocomplete>ul{box-sizing:border-box;font-family:'Microsoft YaHei UI','Segoe UI',system-ui,sans-serif;font-size:10.5px;line-height:13.34px;max-height:280px!important;padding:6px 2px;min-width:0;width:max-content;max-width:min(700px,95vw)}
.dbw-root .cm-tooltip.cm-tooltip-autocomplete>ul>li{box-sizing:border-box;height:24.64px;padding:0 15px;display:flex;align-items:center;gap:0;border-left:none;color:var(--dbw-text);line-height:14.64px;cursor:default}
.dbw-root .cm-tooltip.cm-tooltip-autocomplete>ul>li[aria-selected]{background:var(--dbw-listsel);color:var(--dbw-text)}
.dbw-root .cm-tooltip.cm-tooltip-autocomplete>ul>li:hover:not([aria-selected]){background:var(--dbw-listhover)}

/* lint 红线 + 行号槽（@codemirror/lint 默认配色改为令牌适配） */
.dbw-root .cm-diagnostic{padding:2px 6px;border-left:3px solid var(--dbw-danger,#d33);font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;font-size:12px}
.dbw-root .cm-diagnostic-error{border-left-color:var(--dbw-danger,#e55)}
.dbw-root .cm-diagnostic-warning{border-left-color:var(--dbw-warn,#e9a117)}
.dbw-root .cm-lintRange-error{background-image:linear-gradient(45deg,transparent 65%,var(--dbw-danger,#e55) 90%,transparent 95%);background-size:4px 4px;background-repeat:repeat-x;padding-bottom:1.5px}
.dbw-root .cm-lintRange-warning{background-image:linear-gradient(45deg,transparent 65%,var(--dbw-warn,#e9a117) 90%,transparent 95%);background-size:4px 4px;background-repeat:repeat-x;padding-bottom:1.5px}
.dbw-root .cm-lintPoint-error,.dbw-root .cm-lintPoint-warning{cursor:help}
.dbw-root .cm-lint-marker{width:12px;height:12px;cursor:pointer}
.dbw-root .cm-gutters .cm-lint-marker-error::after{content:'●';color:var(--dbw-danger,#e55);font-size:10px;line-height:12px}
.dbw-root .cm-gutters .cm-lint-marker-warning::after{content:'▲';color:var(--dbw-warn,#e9a117);font-size:9px;line-height:12px}
/* 悬停卡片（SqlHoverPopup 移植）：头=标题+类型药丸 / 细分隔线 / 可滚动元数据体 */
.dbw-root .dbw-hover-card{min-width:230px;max-width:470px;font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;font-size:12px;color:var(--dbw-text);user-select:text}
.dbw-root .dbw-hover-head{padding:8px 12px 6px}
.dbw-root .dbw-hover-titlerow{display:flex;align-items:center;gap:8px;min-width:0}
.dbw-root .dbw-hover-title{font-family:'Cascadia Mono',Consolas,monospace;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbw-root .dbw-hover-pill{flex:none;padding:1px 7px;border-radius:9px;background:var(--dbw-accent-soft);color:var(--dbw-accent);font-size:11px;font-weight:600;line-height:16px}
.dbw-root .dbw-hover-subrest{margin-top:3px;color:var(--dbw-text2);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-root .dbw-hover-rule{height:1px;background:var(--dbw-divider)}
.dbw-root .dbw-hover-body{max-height:320px;overflow-y:auto;overflow-x:hidden;padding:6px 12px 8px}
.dbw-root .dbw-hover-field{display:flex;gap:10px;line-height:20px}
.dbw-root .dbw-hover-flabel{flex:none;width:34px;color:var(--dbw-text3)}
.dbw-root .dbw-hover-fval{min-width:0;color:var(--dbw-text);word-break:break-all}
.dbw-root .dbw-hover-section{margin:7px 0 2px;padding-top:6px;border-top:1px solid var(--dbw-divider);color:var(--dbw-text3);font-size:11px}
.dbw-root .dbw-hover-col{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr) minmax(0,1fr);gap:8px;align-items:center;line-height:19px;font-family:'Cascadia Mono',Consolas,monospace;font-size:11.5px}
.dbw-root .dbw-hover-cname{display:flex;align-items:center;gap:4px;min-width:0;white-space:nowrap;overflow:hidden}
.dbw-root .dbw-hover-ctype{color:var(--dbw-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-root .dbw-hover-cremark{color:var(--dbw-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-root .dbw-hover-badge{flex:none;padding:0 4px;border-radius:3px;background:var(--dbw-tablehead);color:var(--dbw-text3);font-family:system-ui,'Microsoft YaHei',sans-serif;font-size:9px;line-height:14px;font-weight:600}
.dbw-root .dbw-hover-badge-pk{background:var(--dbw-accent-soft);color:var(--dbw-accent)}
.dbw-root .dbw-hover-fk{display:flex;gap:5px;line-height:19px;font-family:'Cascadia Mono',Consolas,monospace;font-size:11.5px;color:var(--dbw-text2)}
.dbw-root .dbw-hover-fkarrow{flex:none;color:var(--dbw-accent);font-weight:600}
.dbw-root .dbw-hover-fktext{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-root .dbw-hover-note{margin-top:2px;color:var(--dbw-text3);font-size:11px;line-height:18px}
.dbw-root .dbw-hover-code{font-family:'Cascadia Mono',Consolas,monospace;font-size:11.5px;line-height:19px;white-space:pre-wrap}
.dbw-root .dbw-hover-hint{color:var(--dbw-text3);font-size:11px;line-height:18px}
.dbw-root .dbw-hover-text{line-height:19px}
/* 参数提示（SqlParamHintPopup 移植）：单行长条——名字+全签名同行，元信息第二行 */
.dbw-root .dbw-paramhint{position:fixed;z-index:1200;box-sizing:border-box;width:max-content;max-width:760px;overflow:hidden;padding:5px 12px;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.22);font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;color:var(--dbw-text);pointer-events:none;white-space:nowrap}
.dbw-root .dbw-paramhint-line1{font-family:'Cascadia Mono',Consolas,monospace;font-size:12.5px;line-height:19px;color:var(--dbw-text)}
.dbw-root .dbw-paramhint-name{color:inherit}
.dbw-root .dbw-paramhint-meta{margin-top:1px;font-size:10.5px;line-height:14px;color:var(--dbw-text3)}
.dbw-root .dbw-paramhint-param{color:inherit}
.dbw-root .dbw-paramhint-cur{color:var(--dbw-accent);font-weight:700}
.dbw-root .dbw-paramhint-sep{color:inherit}
.dbw-root .dbw-paramhint-empty{font-family:system-ui,'Segoe UI','Microsoft YaHei',sans-serif;font-size:11.5px;color:var(--dbw-text3)}
/* 类型徽标 = SqlCompletionPopup 同款几何：22×13.34、10.5 粗体；
   字色统一现代蓝（--dbw-badge-fg），不再按类型分色 */
.dbw-root .cm-completionIcon{width:22px;height:13.34px;line-height:13.34px;flex:none;position:relative;background:transparent;text-align:left;padding:0;opacity:1;box-sizing:border-box;font-size:10.5px;font-family:'Microsoft YaHei UI','Segoe UI',system-ui,sans-serif;font-weight:700;color:var(--dbw-badge-fg)}
.dbw-root .cm-completionIcon::before,.dbw-root .cm-completionIcon::after{content:none}
.dbw-root .cm-completionIcon-表::before{content:'表'}
.dbw-root .cm-completionIcon-视::before{content:'视'}
.dbw-root .cm-completionIcon-列::before{content:'列'}
.dbw-root .cm-completionIcon-过::before{content:'过'}
.dbw-root .cm-completionIcon-函::before{content:'函'}
.dbw-root .cm-completionIcon-序::before{content:'序'}
.dbw-root .cm-completionIcon-架::before{content:'架'}
.dbw-root .cm-completionIcon-键::before{content:'键'}
.dbw-root .cm-completionIcon-连::before{content:'连'}
.dbw-root .cm-completionIcon-片::before{content:'片'}
.dbw-root .cm-completionIcon-同::before{content:'同'}
.dbw-root .cm-completionIcon-·::before{content:'·'}
.dbw-root .cm-completionLabel{flex:none;font-family:Consolas,monospace;font-size:12.5px;line-height:14.64px}
.dbw-root .cm-completionMatchedText{text-decoration:none;font-weight:700}
.dbw-root .cm-completionDetail{font-style:normal!important;color:var(--dbw-text3);margin-left:auto!important;margin-right:0;padding-left:12px;font-size:10.5px;line-height:13.34px;font-family:'Microsoft YaHei UI','Segoe UI',system-ui,sans-serif;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}
.dbw-root .cm-completionInfo{background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:4px;padding:6px 10px;font-size:11px;color:var(--dbw-text2);max-width:340px;white-space:pre-wrap}
/* 补全弹窗保持旧版配色：N6 只收界面分区，弹窗内仍是白卡/蓝徽标/旧选中灰 */
@media (prefers-color-scheme: light){
  .dbw-root .cm-tooltip.cm-tooltip-autocomplete{
    --dbw-card:#FFFFFF;
    --dbw-inputborder:#CECECE;
    --dbw-text:#3B3B3B;
    --dbw-listsel:#E8E8E8;
    --dbw-listhover:#F2F2F2;
    --dbw-badge-fg:#2563EB;
  }
  .dbw-root .cm-completionInfo{
    --dbw-card:#FFFFFF;
    --dbw-cardborder:#E5E5E5;
    --dbw-text2:#616161;
  }
}

/* ── 右键菜单（编辑器 / 执行计划「引用到会话」）── */
.dbw-ctxmenu{position:fixed;z-index:10020;min-width:208px;padding:4px 0;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);font-size:12px;color:var(--dbw-text);user-select:none}
.dbw-ctxitem{display:flex;align-items:center;gap:24px;padding:5px 14px;line-height:18px;cursor:pointer;white-space:nowrap}
.dbw-ctxhint{margin-left:auto;color:var(--dbw-text3);font-size:11px;letter-spacing:.2px}
.dbw-ctxitem:hover{background:var(--dbw-listhover)}
.dbw-ctxitem[data-disabled='1']{opacity:.45;cursor:default;background:transparent}
.dbw-ctxsep{height:1px;margin:4px 0;background:var(--dbw-divider)}

/* ── SQL 设置弹窗（标题栏 38 | 左类别导航 + 右细行面板 | 底部提示）── */
.dbw-set-modal{display:flex;flex-direction:column;width:700px;height:520px;max-width:calc(100vw - 32px);max-height:calc(100vh - 60px);background:var(--dbw-sub);border:1px solid var(--dbw-cardborder);border-radius:10px;box-shadow:0 8px 32px rgba(0,0,0,.35);color:var(--dbw-text);overflow:hidden}
@media (prefers-color-scheme: light){
  .dbw-set-modal{background:var(--dbw-card)}
}
.dbw-set-caption{position:relative;flex:none;height:38px;display:flex;align-items:center;justify-content:center;border-bottom:1px solid var(--dbw-divider);cursor:move;user-select:none}
.dbw-set-modal[data-dragging='1']{user-select:none}
.dbw-set-title{font-size:13px;font-weight:600;color:var(--dbw-text)}
.dbw-set-close{position:absolute;right:10px;top:7px;width:28px;height:24px;display:flex;align-items:center;justify-content:center;border:none;border-radius:4px;background:transparent;color:var(--dbw-text);cursor:pointer;padding:0}
.dbw-set-close:hover{background:var(--dbw-danger);color:#fff}
.dbw-set-body{flex:1;display:flex;min-height:0;min-width:0}
.dbw-set-nav{flex:none;width:140px;padding:10px 8px;border-right:1px solid var(--dbw-divider);background:var(--dbw-left);box-sizing:border-box}
.dbw-set-navitem{display:block;width:100%;height:30px;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--dbw-text2);font-size:12px;font-family:inherit;text-align:left;white-space:nowrap;cursor:pointer}
.dbw-set-navitem:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-set-navitem[data-on='1']{background:var(--dbw-listsel);color:var(--dbw-text);font-weight:600}
.dbw-set-pane{flex:1;min-width:0;overflow-y:auto;padding:10px 20px 14px}
.dbw-set-pane::-webkit-scrollbar{width:14px;height:14px;background:transparent}
.dbw-set-pane::-webkit-scrollbar-track{background:transparent}
.dbw-set-pane::-webkit-scrollbar-thumb{border-radius:7px;border:3px solid transparent;background-clip:padding-box;background-color:rgba(var(--dbw-sbt),0.27);min-height:48px}
.dbw-set-pane:hover::-webkit-scrollbar-thumb{background-color:rgba(var(--dbw-sbt),0.45)}
.dbw-set-pane::-webkit-scrollbar-thumb:active{background-color:rgba(var(--dbw-sbt),0.62)}
.dbw-set-pane::-webkit-scrollbar-button{display:none}
.dbw-set-row{display:grid;grid-template-columns:auto 1fr;align-items:center;min-height:34px;padding:0 2px;box-sizing:border-box}
.dbw-set-row+.dbw-set-row{border-top:1px solid var(--dbw-hair)}
.dbw-set-label{display:flex;align-items:center;margin-right:16px;font-size:12px;color:var(--dbw-text)}
.dbw-set-tiplabel{cursor:help}
.dbw-set-tip{position:fixed;z-index:10030;box-sizing:border-box;max-width:260px;width:max-content;transform:translateY(-50%);padding:6px 9px;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:5px;box-shadow:0 4px 16px rgba(0,0,0,.2);font-size:11.5px;line-height:1.55;color:var(--dbw-text);pointer-events:none;white-space:normal;word-break:break-word}
.dbw-set-ctrl{justify-self:end;display:flex;align-items:center}
.dbw-set-preview{margin:12px 0 2px;padding:9px 12px;border:1px solid var(--dbw-cardborder);border-radius:6px;background:var(--dbw-input);color:var(--dbw-text);white-space:pre;overflow:hidden}
.dbw-set-hint{flex:none;display:flex;align-items:center;justify-content:flex-end;height:26px;padding:0 20px;border-top:1px solid var(--dbw-divider);font-size:11px;color:var(--dbw-text3)}
/* 快捷键录入：键帽按钮 + 冲突提示 */
.dbw-set-shortcut{display:flex;align-items:center;gap:8px}
.dbw-keycap{min-width:110px;padding:3px 10px;border:1px solid var(--dbw-cardborder);border-radius:5px;background:var(--dbw-input);color:var(--dbw-text);font-family:Consolas,'Cascadia Mono',monospace;font-size:12px;cursor:pointer;text-align:center}
.dbw-keycap:hover{border-color:var(--dbw-accent)}
.dbw-keycap[data-capture='1']{border-color:var(--dbw-accent);color:var(--dbw-accent);box-shadow:inset 0 0 0 1px var(--dbw-accent)}
.dbw-set-shortcut-err{color:#e06c75;font-size:11px;white-space:nowrap}
.dbw-set-shortcut-hint{padding:8px 2px 0;font-size:11px;color:var(--dbw-text3);line-height:1.5}
.dbw-set-resetkeys{padding:3px 12px;border:1px solid var(--dbw-cardborder);border-radius:5px;background:transparent;color:var(--dbw-text2);cursor:pointer;font-size:12px}
.dbw-set-resetkeys:hover{border-color:var(--dbw-accent);color:var(--dbw-text)}
/* 关于（插件介绍） */
.dbw-about{font-size:12px;color:var(--dbw-text2)}
.dbw-about-hero{display:flex;align-items:center;gap:12px;padding:6px 0 10px}
.dbw-about-logo{width:42px;height:42px;flex:none;display:flex;align-items:center;justify-content:center;border:1px solid var(--dbw-cardborder);border-radius:9px;background:var(--dbw-input);color:var(--dbw-text)}
.dbw-about-name{font-size:15px;font-weight:600;color:var(--dbw-text);line-height:1.3}
.dbw-about-sub{margin-top:2px;font-size:12px;color:var(--dbw-text2)}
.dbw-about-ver{margin-left:auto;flex:none;padding:2px 8px;border:1px solid var(--dbw-cardborder);border-radius:10px;background:var(--dbw-input);font-size:11px;color:var(--dbw-text3);font-family:Consolas,'Cascadia Mono',monospace}
.dbw-about-desc{padding:0 0 10px;border-bottom:1px solid var(--dbw-hair);line-height:1.7;color:var(--dbw-text2)}
.dbw-about-sec{padding:10px 0 0}
.dbw-about-sec h4{margin:0 0 6px;font-size:12px;font-weight:600;color:var(--dbw-text)}
.dbw-about-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
.dbw-about-list li{position:relative;padding-left:14px;line-height:1.6}
.dbw-about-list li::before{content:'';position:absolute;left:3px;top:8px;width:4px;height:4px;border-radius:50%;background:var(--dbw-text3)}
.dbw-about-tags{display:flex;flex-wrap:wrap;gap:6px}
.dbw-about-tag{padding:2px 8px;border:1px solid var(--dbw-cardborder);border-radius:10px;background:var(--dbw-input);font-size:11px;color:var(--dbw-text2);white-space:nowrap}
.dbw-about code{padding:0 4px;border:1px solid var(--dbw-hair);border-radius:3px;background:var(--dbw-sub);font-family:Consolas,'Cascadia Mono',monospace;font-size:11px;color:var(--dbw-text)}
.dbw-about-foot{padding:12px 0 2px;line-height:1.6;font-size:11px;color:var(--dbw-text3)}

/* 开关（SqlSwitch：40×22 圆端轨道 + 白圆钮；开=强调色） */
.dbw-set-switch{position:relative;width:40px;height:22px;border:none;border-radius:11px;background:#9A9996;cursor:pointer;padding:0;flex:none;transition:background-color .12s ease}
.dbw-set-switch[data-on='1']{background:var(--dbw-accent)}
.dbw-set-knob{position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .09s ease-out}
.dbw-set-switch[data-on='1'] .dbw-set-knob{transform:translateX(18px)}

/* 字体选择（输入框 + ▾ 预设菜单；不用原生 select——不可编辑） */
.dbw-set-combo{position:relative;display:flex;align-items:center;width:240px;height:26px;box-sizing:border-box;background:var(--dbw-input);border:1px solid var(--dbw-inputborder);border-radius:4px}
.dbw-set-combo:focus-within{border-color:var(--dbw-accent)}
.dbw-set-combo input{flex:1;min-width:0;height:100%;border:none;background:transparent;color:var(--dbw-text);font-size:12px;padding:0 6px;outline:none;font-family:inherit}
.dbw-set-combo-btn{width:22px;height:100%;display:flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--dbw-text2);cursor:pointer;padding:0;flex:none}
.dbw-set-combo-btn:hover{background:var(--dbw-listhover)}
.dbw-set-menu{position:absolute;top:calc(100% + 3px);left:0;right:0;z-index:30;max-height:220px;overflow:auto;background:var(--dbw-card);border:1px solid var(--dbw-cardborder);border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.3);padding:3px 0}
.dbw-set-menu-item{padding:4px 10px;font-size:12px;color:var(--dbw-text);cursor:pointer;white-space:nowrap}
.dbw-set-menu-item:hover{background:var(--dbw-listhover)}
.dbw-set-menu-item[data-on='1']{color:var(--dbw-accent)}

/* 字号步进条（− 滑杆 + 数值） */
.dbw-set-step{width:18px;height:22px;border:none;background:transparent;color:var(--dbw-text2);font-size:14px;font-weight:700;cursor:pointer;padding:0;line-height:22px;flex:none}
.dbw-set-step:hover{color:var(--dbw-text)}
.dbw-set-slider{-webkit-appearance:none;appearance:none;width:150px;height:16px;margin:0 2px;background:transparent;cursor:pointer;flex:none}
.dbw-set-slider::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:var(--dbw-divider)}
.dbw-set-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:10px;height:16px;margin-top:-6px;border-radius:3px;background:var(--dbw-text3);border:1px solid var(--dbw-inputborder)}
.dbw-set-slider:hover::-webkit-slider-thumb{background:var(--dbw-text2)}
.dbw-set-value{width:40px;text-align:right;font-family:Consolas,'Cascadia Mono',monospace;font-size:12px;color:var(--dbw-text);flex:none}

/* 安全设置：AI 访问授权表 + 审计日志（中性灰阶 + 语义色仅用于状态） */
.dbw-field-hint{font-size:11px;line-height:1.55;color:var(--dbw-text3);margin:-4px 0 10px}
.dbw-field-hint.warn{color:var(--dbw-warn)}
.dbw-approve-tool{margin-left:8px;padding:0 5px;border:1px solid var(--dbw-cardborder);border-radius:3px;font-family:Consolas,'Cascadia Mono',monospace;font-size:10px;font-weight:400;color:var(--dbw-text3)}
.dbw-sec{display:flex;flex-direction:column;gap:10px;font-size:12px}
.dbw-sec-note{line-height:1.65;color:var(--dbw-text2);background:var(--dbw-sub);border:1px solid var(--dbw-hair);border-radius:4px;padding:8px 10px}
.dbw-sec-note b{color:var(--dbw-text);font-weight:600}
.dbw-sec-note code{padding:0 4px;border:1px solid var(--dbw-hair);border-radius:3px;background:var(--dbw-input);font-family:Consolas,'Cascadia Mono',monospace;font-size:11px;color:var(--dbw-text)}
.dbw-sec-warn{line-height:1.55;color:var(--dbw-warn);border:1px solid var(--dbw-cardborder);border-radius:4px;padding:6px 10px;background:var(--dbw-sub)}
.dbw-sec-err{color:var(--dbw-danger)}
.dbw-sec-empty{color:var(--dbw-text3);padding:10px 0}
.dbw-sec-list{display:flex;flex-direction:column;border:1px solid var(--dbw-cardborder);border-radius:4px;overflow:hidden}
.dbw-sec-row{display:flex;align-items:center;gap:12px;padding:8px 10px;border-top:1px solid var(--dbw-hair)}
.dbw-sec-row:first-child{border-top:none}
.dbw-sec-meta{flex:1;min-width:0}
.dbw-sec-name{display:flex;align-items:center;gap:6px;font-weight:600;color:var(--dbw-text);min-width:0}
.dbw-sec-sub{margin-top:2px;font-size:11px;color:var(--dbw-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-sec-badge{flex:none;padding:0 5px;border:1px solid var(--dbw-cardborder);border-radius:3px;background:var(--dbw-input);font-size:10px;font-weight:400;color:var(--dbw-text3)}
.dbw-sec-badge.warn{color:var(--dbw-warn)}
.dbw-sec-levels{display:flex;flex:none}
.dbw-sec-level{height:24px;padding:0 9px;border:1px solid var(--dbw-inputborder);background:var(--dbw-input);color:var(--dbw-text2);font-size:11px;font-family:inherit;cursor:pointer;margin-left:-1px}
.dbw-sec-level:first-child{border-radius:4px 0 0 4px;margin-left:0}
.dbw-sec-level:last-child{border-radius:0 4px 4px 0}
.dbw-sec-level:hover{background:var(--dbw-listhover);color:var(--dbw-text)}
.dbw-sec-level[data-on='1']{position:relative;z-index:1;border-color:var(--dbw-accent);background:var(--dbw-selbg,var(--dbw-listhover));color:var(--dbw-accent);font-weight:600}
.dbw-sec-level:disabled{opacity:.55;cursor:default}
.dbw-sec-actions{display:flex;gap:8px;align-items:center}
.dbw-sec-audit{display:flex;flex-direction:column;max-height:400px;overflow-y:auto;border:1px solid var(--dbw-cardborder);border-radius:4px}
.dbw-sec-auditrow{display:grid;grid-template-columns:auto auto auto minmax(0,1fr);gap:2px 10px;align-items:baseline;padding:5px 8px;border-top:1px solid var(--dbw-hair);font-family:Consolas,'Cascadia Mono',monospace;font-size:11px;color:var(--dbw-text2)}
.dbw-sec-auditrow:first-child{border-top:none}
.dbw-sec-at{grid-column:1;color:var(--dbw-text3);white-space:nowrap}
.dbw-sec-atool{grid-column:2;color:var(--dbw-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-sec-ares{grid-column:3;white-space:nowrap}
.dbw-sec-ares[data-result='ok']{color:var(--dbw-green)}
.dbw-sec-ares[data-result='denied'],.dbw-sec-ares[data-result='approval-denied'],.dbw-sec-ares[data-result='error']{color:var(--dbw-danger)}
.dbw-sec-aprof{grid-column:4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbw-sec-adec{grid-column:1/-1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dbw-text3)}
`

