// 宣告 TypeScript 匯入 Vue 單檔元件時使用的模組型別。
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

declare const __CIVIC_SOURCE__: import('./source').SourceMetadata
