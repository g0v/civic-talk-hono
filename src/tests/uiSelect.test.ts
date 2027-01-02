// 驗證共用下拉選單把屬性傳給 select 本身，外層只負責放箭頭。
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, h } from 'vue'
import { expect, it } from 'vite-plus/test'
import UiSelect from '../components/ui/UiSelect.vue'

it('id、required、disabled 與 class 落在 select，label 與表單驗證才有效', async () => {
  const html = await renderToString(
    createSSRApp(() =>
      h(UiSelect, { id: 'category', required: true, disabled: true, class: 'custom', modelValue: '' }, () => [h('option', { value: 'bug' }, '錯誤')])
    )
  )
  const [wrapper, select] = html.match(/<(?:span|select)[^>]*>/g)!
  expect(wrapper).not.toMatch(/id=|required|disabled|custom/)
  expect(select).toMatch(/^<select(?=.* id="category")(?=.* required)(?=.* disabled)(?=.* class="[^"]*custom)/)
  expect(html).toMatch(/<select[^>]*>.*<option value="bug">錯誤<\/option>.*<\/select>/)
})
