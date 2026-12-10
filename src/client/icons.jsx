// 图标：VS Code Codicons + MSSQL 扩展同款 16×16 线性图标（均随 currentColor 着色）。
// 来源：microsoft/vscode-codicons（MIT）、microsoft/vscode-mssql media/*.svg。

function Ico({ children }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export function IconPlay() {
  return <Ico><path d="M4.506 3.50305L12.501 8.00005L4.501 12.5L4.506 3.50305ZM4.502 1.99805C3.718 1.99805 3 2.62605 3 3.50005V12.5C3 13.374 3.718 14.002 4.502 14.002C4.747 14.002 4.998 13.941 5.235 13.807L13.235 9.30705C14.254 8.73405 14.254 7.26605 13.235 6.69205L5.235 2.19305C4.997 2.05905 4.746 1.99805 4.502 1.99805Z" /></Ico>
}

export function IconStop() {
  return <Ico><path d="M12.5 3.5V12.5H3.5V3.5H12.5ZM12.5 2H3.5C2.672 2 2 2.672 2 3.5V12.5C2 13.328 2.672 14 3.5 14H12.5C13.328 14 14 13.328 14 12.5V3.5C14 2.672 13.328 2 12.5 2Z" /></Ico>
}

export function IconPlan() {
  return <Ico><path d="M13.06 10.49H15v5H10.22v-5h1.89v-2H3.59v2H5.48v5H.75v-5h1.9v-3H7.38v-2H5.48v-5h4.74v5H8.33v2h4.74Zm-8.53 4v-3H1.69v3Zm1.9-13v3H9.27v-3Zm7.58 13v-3H11.17v3Z" /></Ico>
}

export function IconPlanActual() {
  return (
    <Ico>
      <path d="M5 5H0V0h5V5zM1 4h3V1H1V4z" />
      <path d="M16 5h-5V0h5V5zM12 4h3V1h-3V4z" />
      <path d="M8 .5l.8.8L8 2h3V3H8l.7.7L8 4.5l-2-2L8 .5z" />
      <path d="M5 16H0v-5h5V16zM1 15h3v-3H1V15z" />
      <path d="M4.5 8L3.7 8.7 3 8v3H2V8L1.3 8.7.5 8l2-2L4.5 8z" />
    </Ico>
  )
}

export function IconResults() {
  return <Ico><path d="M13.5 2h-12l-.5.5v11l.5.5h12l.5-.5v-11l-.5-.5zM2 3h11v1H2V3zm7 4H6V5h3v2zm0 1v2H6V8h3zM2 5h3v2H2V5zm0 3h3v2H2V8zm0 5v-2h3v2H2zm4 0v-2h3v2H6zm7 0h-3v-2h3v2zm0-3h-3V8h3v2zm-3-3V5h3v2h-3z" /></Ico>
}

export function IconUndo() {
  return <Ico><path d="M3.001 2.5C3.001 2.224 3.225 2 3.501 2C3.777 2 4.001 2.224 4.001 2.5V6.343L7.172 3.172C8.734 1.609 11.267 1.609 12.829 3.172C14.391 4.734 14.391 7.266 12.829 8.828L7.804 13.854C7.608 14.049 7.292 14.049 7.097 13.854C6.901 13.658 6.901 13.342 7.097 13.146L12.122 8.121C13.293 6.95 13.293 5.05 12.122 3.879C10.95 2.707 9.051 2.707 7.879 3.879L4.758 7H8.501C8.777 7 9.001 7.224 9.001 7.5C9.001 7.776 8.777 8 8.501 8H3.601C3.27 8 3.001 7.731 3.001 7.4V2.5Z" /></Ico>
}

export function IconRedo() {
  return <Ico><path d="M13 2.5C13 2.224 12.777 2 12.5 2C12.224 2 12 2.224 12 2.5V6.343L8.829 3.172C7.267 1.609 4.735 1.609 3.173 3.172C1.61 4.734 1.61 7.266 3.173 8.828L8.198 13.854C8.393 14.049 8.71 14.049 8.905 13.854C9.1 13.658 9.1 13.342 8.905 13.146L3.88 8.121C2.708 6.95 2.708 5.05 3.88 3.879C5.051 2.707 6.951 2.707 8.122 3.879L11.244 7H7.5C7.224 7 7 7.224 7 7.5C7 7.776 7.224 8 7.5 8H12.4C12.732 8 13 7.731 13 7.4V2.5Z" /></Ico>
}

// 注释 / 反注释：按 SSMS（VS ImageCatalog commentcode / uncommentcode 16×16）逐像素还原。
// 文字行用 currentColor 随主题重着色，绿色行 / 蓝色螺旋箭头保留 SSMS 原始色。
export function IconComment() {
  return (
    <Ico>
      <g shapeRendering="crispEdges">
        <rect x="2" y="3" width="4" height="1" />
        <rect x="7" y="3" width="8" height="1" />
        <rect x="7" y="6" width="8" height="1" fill="#11910D" />
        <rect x="10" y="9" width="5" height="1" />
        <rect x="7" y="12" width="8" height="1" />
      </g>
    </Ico>
  )
}

export function IconUncomment() {
  return (
    <Ico>
      <g shapeRendering="crispEdges">
        <rect x="7" y="3" width="7" height="1" />
        <rect x="6" y="6" width="8" height="1" />
        <rect x="9" y="9" width="5" height="1" />
        <rect x="6" y="12" width="8" height="1" />
        <g fill="#006CBF">
          <rect x="0" y="0" width="1" height="1" fillOpacity=".87" />
          <rect x="2" y="0" width="1" height="1" fillOpacity=".19" />
          <rect x="3" y="0" width="1" height="1" fillOpacity=".81" />
          <rect x="4" y="0" width="1" height="1" />
          <rect x="5" y="0" width="1" height="1" fillOpacity=".75" />
          <rect x="6" y="0" width="1" height="1" fillOpacity=".13" />
          <rect x="0" y="1" width="1" height="1" />
          <rect x="1" y="1" width="1" height="1" fillOpacity=".19" />
          <rect x="2" y="1" width="1" height="1" fillOpacity=".87" />
          <rect x="3" y="1" width="1" height="1" fillOpacity=".25" />
          <rect x="5" y="1" width="1" height="1" fillOpacity=".5" />
          <rect x="6" y="1" width="1" height="1" fillOpacity=".75" />
          <rect x="0" y="2" width="1" height="1" />
          <rect x="1" y="2" width="1" height="1" fillOpacity=".87" />
          <rect x="2" y="2" width="1" height="1" fillOpacity=".19" />
          <rect x="6" y="2" width="1" height="1" />
          <rect x="0" y="3" width="1" height="1" fillOpacity=".94" />
          <rect x="1" y="3" width="1" height="1" />
          <rect x="2" y="3" width="1" height="1" />
          <rect x="3" y="3" width="1" height="1" fillOpacity=".87" />
          <rect x="5" y="3" width="1" height="1" fillOpacity=".31" />
          <rect x="6" y="3" width="1" height="1" fillOpacity=".87" />
          <rect x="4" y="4" width="1" height="1" fillOpacity=".19" />
          <rect x="5" y="4" width="1" height="1" fillOpacity=".87" />
          <rect x="6" y="4" width="1" height="1" fillOpacity=".19" />
          <rect x="3" y="5" width="1" height="1" fillOpacity=".19" />
          <rect x="4" y="5" width="1" height="1" fillOpacity=".87" />
          <rect x="5" y="5" width="1" height="1" fillOpacity=".19" />
          <rect x="2" y="6" width="1" height="1" fillOpacity=".19" />
          <rect x="3" y="6" width="1" height="1" fillOpacity=".87" />
          <rect x="4" y="6" width="1" height="1" fillOpacity=".19" />
          <rect x="2" y="7" width="1" height="1" fillOpacity=".81" />
          <rect x="3" y="7" width="1" height="1" fillOpacity=".19" />
        </g>
      </g>
    </Ico>
  )
}

export function IconSave() {
  return <Ico><path d="M14.414 3.207L12.793 1.586C12.421 1.213 11.905 1 11.379 1H3C1.897 1 1 1.897 1 3V13C1 14.103 1.897 15 3 15H13C14.103 15 15 14.103 15 13V4.621C15 4.095 14.787 3.579 14.414 3.207ZM9 2V3.5C9 3.776 8.776 4 8.5 4H6.5C6.224 4 6 3.776 6 3.5V2H9ZM5 14V9.5C5 9.224 5.224 9 5.5 9H10.5C10.776 9 11 9.224 11 9.5V14H5ZM14 13C14 13.551 13.551 14 13 14H12V9.5C12 8.673 11.327 8 10.5 8H5.5C4.673 8 4 8.673 4 9.5V14H3C2.449 14 2 13.551 2 13V3C2 2.449 2.449 2 3 2H5V3.5C5 4.327 5.673 5 6.5 5H8.5C9.327 5 10 4.327 10 3.5V2H11.379C11.642 2 11.9 2.107 12.086 2.293L13.707 3.914C13.893 4.1 14 4.358 14 4.621V13Z" /></Ico>
}

export function IconFolder() {
  return <Ico><path d="M2 4.5V6H5.58579C5.71839 6 5.84557 5.94732 5.93934 5.85355L7.29289 4.5L5.93934 3.14645C5.84557 3.05268 5.71839 3 5.58579 3H3.5C2.67157 3 2 3.67157 2 4.5ZM1 4.5C1 3.11929 2.11929 2 3.5 2H5.58579C5.98361 2 6.36514 2.15804 6.64645 2.43934L8.20711 4H12.5C13.8807 4 15 5.11929 15 6.5V11.5C15 12.8807 13.8807 14 12.5 14H3.5C2.11929 14 1 12.8807 1 11.5V4.5ZM2 7V11.5C2 12.3284 2.67157 13 3.5 13H12.5C13.3284 13 14 12.3284 14 11.5V6.5C14 5.67157 13.3284 5 12.5 5H8.20711L6.64645 6.56066C6.36514 6.84197 5.98361 7 5.58579 7H2Z" /></Ico>
}

/** SSMS 工具栏同款「打开脚本」：金色文件夹 + 左上蓝色循环箭头。
 *  固定色，深色主题在 styles.js 里按媒体查询换一档明度（藏青/暗金在深底上看不见）。 */
export function IconSsmsOpen() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path className="dbw-ssms-folder-line" d="M5.9 4.5h8.2a.9.9 0 0 1 .9.9v7.7a.9.9 0 0 1-.9.9H2.4"
        stroke="#D3A35B" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      <path className="dbw-ssms-folder-flap" d="M2.4 9l9.1-.6 1 5.6H2.4z" fill="#D3A35B" strokeLinejoin="round" />
      <path className="dbw-ssms-arrow" d="M6.8 5.25A2.9 2.9 0 1 1 5.23 1.87" stroke="#1B5790" strokeWidth="1.4" strokeLinecap="round" />
      <path className="dbw-ssms-arrowhead" d="M7.2 2.8 4.35 2.88 5.45.52z" fill="#1B5790" />
    </svg>
  )
}

/** SSMS 工具栏同款「保存」：深蓝软盘 + 顶部浅色快门槽（槽内右侧小滑块）。 */
export function IconSsmsSave() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect className="dbw-ssms-body" x="1.4" y="1.4" width="13.2" height="13.2" rx="1.7" fill="#00498A" />
      <path className="dbw-ssms-shutter" d="M6.1 1.4h5.6v4.1a.9.9 0 0 1-.9.9H7a.9.9 0 0 1-.9-.9z" fill="#CBCDDD" />
      <rect className="dbw-ssms-slider" x="8.5" y="1.4" width="1.7" height="3.1" fill="#00498A" />
    </svg>
  )
}

/** SSMS 工具栏同款「分析」（Parse，Ctrl+F5）：粗笔画绿色对勾（无文档底，占满 16×16）。
 *  固定色，深色主题在 styles.js 里按媒体查询换一档明度。 */
export function IconSsmsParse() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path className="dbw-ssms-check" d="M2.7 8.2 5.9 11.7 13.4 2.7" stroke="#2E9E38" strokeWidth="2.7"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function IconRefresh() {
  return <Ico><path d="M3 8C3 5.239 5.239 3 8 3C9.635 3 11.088 3.785 12.001 5H10C9.724 5 9.5 5.224 9.5 5.5C9.5 5.776 9.724 6 10 6H13C13.276 6 13.5 5.776 13.5 5.5V2.5C13.5 2.224 13.276 2 13 2C12.724 2 12.5 2.224 12.5 2.5V4.031C11.401 2.786 9.793 2 8 2C4.686 2 2 4.686 2 8C2 11.314 4.686 14 8 14C11.13 14 13.7 11.604 13.976 8.545C14 8.27 13.798 8.027 13.523 8.002C13.247 7.977 13.004 8.18 12.98 8.455C12.75 11.003 10.608 13 8 13C5.239 13 3 10.761 3 8Z" /></Ico>
}

export function IconPlug() {
  return <Ico><path d="M10.723 4H10V1.5a.5.5 0 0 0-1 0V4H7V1.5a.5.5 0 0 0-1 0V4h-.723A1.278 1.278 0 0 0 4 5.278V8a4 4 0 0 0 3.5 3.969V14.5a.5.5 0 0 0 1 0v-2.531A4 4 0 0 0 12 8V5.278C12 4.573 11.427 4 10.723 4ZM11 8a3 3 0 1 1-6 0V5.278A.278.278 0 0 1 5.277 5h5.445a.278.278 0 0 1 .278.278V8Z" /></Ico>
}

export function IconAddConnection() {
  return (
    <Ico>
      <path d="M7.5 4H6V1.5a.5.5 0 0 0-1 0V4H3V1.5a.5.5 0 0 0-1 0V4H.5L0 4.5V8a4 4 0 0 0 3.5 3.95V16h1v-4.05A4 4 0 0 0 8 8V4.5L7.5 4ZM7 8a3 3 0 1 1-6 0V5h6v3Z" />
      <path d="M16 13h-3v3h-1v-3H9v-1h3V9h1v3h3v1Z" />
    </Ico>
  )
}

export function IconSidebar() {
  return <Ico><path d="M12.5 1A2.5 2.5 0 0 1 15 3.5v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 1 12.5v-9A2.5 2.5 0 0 1 3.5 1h9Zm0 13c.828 0 1.5-.672 1.5-1.5v-9c0-.828-.672-1.5-1.5-1.5H7v12h5.5Z" /></Ico>
}

export function IconPlus() {
  return <Ico><path d="M8 1.5a.5.5 0 0 0-1 0V7H1.5a.5.5 0 0 0 0 1H7v5.5a.5.5 0 0 0 1 0V8h5.5a.5.5 0 0 0 0-1H8V1.5Z" /></Ico>
}

export function IconChevronDown() {
  return <Ico><path d="M3.146 5.854 7.646 10.354a.5.5 0 0 0 .708 0l4.5-4.5a.5.5 0 0 0-.708-.707L8 9.293 3.854 5.146a.5.5 0 0 0-.708.708Z" /></Ico>
}

export function IconChevronRight() {
  return <Ico><path d="M5.146 3.146 9.646 7.646a.5.5 0 0 1 0 .708l-4.5 4.5a.5.5 0 0 1-.708-.708L8.293 8 4.438 4.146a.5.5 0 0 1 .708-.708Z" /></Ico>
}

export function IconTrash() {
  return <Ico><path d="M14 2H10C10 0.897 9.103 0 8 0C6.897 0 6 0.897 6 2H2C1.724 2 1.5 2.224 1.5 2.5C1.5 2.776 1.724 3 2 3H2.54L3.349 12.708C3.456 13.994 4.55 15 5.84 15H10.159C11.449 15 12.543 13.993 12.65 12.708L13.459 3H13.999C14.275 3 14.499 2.776 14.499 2.5C14.499 2.224 14.275 2 13.999 2H14ZM8 1C8.551 1 9 1.449 9 2H7C7 1.449 7.449 1 8 1ZM11.655 12.625C11.591 13.396 10.934 14 10.16 14H5.841C5.067 14 4.41 13.396 4.346 12.625L3.544 3H12.458L11.656 12.625H11.655ZM7 5.5V11.5C7 11.776 6.776 12 6.5 12C6.224 12 6 11.776 6 11.5V5.5C6 5.224 6.224 5 6.5 5C6.776 5 7 5.224 7 5.5ZM10 5.5V11.5C10 11.776 9.776 12 9.5 12C9.224 12 9 11.776 9 11.5V5.5C9 5.224 9.224 5 9.5 5C9.776 5 10 5.224 10 5.5Z" /></Ico>
}

export function IconStarFull() {
  return <Ico><path d="M15.022 7.255 12.203 10.003l.666 3.88a.75.75 0 0 1-1.093.789L8 13.057l-3.484 1.832a.75.75 0 0 1-1.088-.789l.666-3.88-2.819-2.748a.75.75 0 0 1 .528-1.28l3.896-.566L7.145 1.532a.75.75 0 0 1 1.43 0l1.742 3.53 3.896.566a.75.75 0 0 1 .809 1.627Z" /></Ico>
}

export function IconStarEmpty() {
  return <Ico><path d="M11.928 15a.75.75 0 0 1-.444-.111L8 13.056l-3.484 1.832a.75.75 0 0 1-1.088-.789l.666-3.88-2.819-2.748a.75.75 0 0 1 .528-1.28l3.896-.566L7.144 1.532a.75.75 0 0 1 1.43 0l1.742 3.53 3.896.566a.75.75 0 0 1 .809 1.627l-2.819 2.748.666 3.88a.75.75 0 0 1-.544.828.75.75 0 0 1-.396.289ZM7.96 1.974 6.066 5.975l-4.416.641 3.221 3.037-.754 4.397L8 11.925l3.892 2.047-.763-4.319 3.195-3.115-4.39-.563L7.959 1.974Z" /></Ico>
}
