import { imagePipeline } from '@lector/core'
import { testImageCommand } from '@lector/shell-web'
import { t } from './i18n.ts'
import { splitUploadCommand } from './imageUpload.ts'
import type { SettingsForm } from './settingsForm.ts'
import { cellRow, groupLabel, h, row, textField } from './settingsRows.ts'
import { Slider, Switch } from './ui.ts'

export function buildImages(images: HTMLElement, form: SettingsForm) {
  const initial = form.read()
  const copy = Switch(initial.imageCopy, form.setImageCopy, { signal: form.signal })
  const auto = Switch(initial.imageUploadAuto, imageUploadAuto => form.patch({ imageUploadAuto }), { signal: form.signal })
  copy.dataset.field = 'imageCopy'
  auto.dataset.field = 'imageUploadAuto'
  const copyRow = row(t('imageCopy'), copy, t('imageCopyHint'))
  const dirRow = row(t('imageCopyDir'), textField(form, 'imageCopyDir', 'images'), t('imageCopyDirHint'))
  const autoRow = row(t('imageUploadAuto'), auto, t('imageUploadAutoHint'))
  const copyHint = copyRow.querySelector('.row-hint')!
  const dirHint = dirRow.querySelector('.row-hint')!
  const autoHint = autoRow.querySelector('.row-hint')!
  const timeout = Slider(
    Math.round(initial.imageCommandTimeoutMs / 1000), 1, 300, 1,
    seconds => form.patch({ imageCommandTimeoutMs: seconds * 1000 }), n => n + 's', { signal: form.signal },
  )
  images.append(
    groupLabel(t('imageGroupLocal')), copyRow, dirRow,
    groupLabel(t('imageGroupHost')),
    row(t('imageCommand'), textField(form, 'imageCommand', 'picgo upload'), t('imageCommandHint')),
    autoRow, groupLabel(t('settingsGroupCommandOptions')),
    row(t('imageCommandArgs'), textField(form, 'imageCommandArgs', '-d -v')),
    cellRow(t('imageCommandTimeoutSec'), timeout), commandTest(form),
  )

  // 可用性和说明只看与实际插图相同的管线，锁住时仍显示生效值。
  form.watch(s => {
    const plan = imagePipeline(s)
    const off = plan.upload === 'off'
    copy.set(plan.copy)
    copy.setDisabled(off)
    auto.set(plan.upload === 'auto')
    auto.setDisabled(off || !plan.copy)
    copyHint.textContent = t(off ? 'imageCopyHintLocked' : plan.copy ? 'imageCopyHint' : 'imageCopyHintOff')
    dirHint.textContent = t(plan.copy ? 'imageCopyDirHint' : 'imageCopyDirHintFallback')
    autoHint.textContent = t(off ? 'imageUploadAutoHintLocked' : plan.copy ? 'imageUploadAutoHint' : 'imageUploadAutoHintForced')
    timeout.set(Math.round(s.imageCommandTimeoutMs / 1000))
  })
}

/** 一次只执行一条测试命令。改过参数或关闭面板后，不再展示这次的结果。 */
function commandTest(form: SettingsForm) {
  const host = h('div', 'settings-row settings-row-stack settings-test-row')
  const button = h('button', 'btn btn-ghost')
  button.type = 'button'
  button.textContent = t('imageTestCommand')
  const result = h('div', 'row-hint')
  host.append(button, result)

  let running = false
  let version = 0
  let previous = ''
  form.watch(s => {
    const key = JSON.stringify([s.imageCommand, s.imageCommandArgs, s.imageCommandTimeoutMs])
    if (key !== previous) {
      previous = key
      version++
      result.textContent = ''
      delete result.dataset.invalid
    }
    button.disabled = running || imagePipeline(s).upload === 'off'
  })

  const { signal } = form
  button.addEventListener('click', async () => {
    if (button.disabled) return
    const settings = form.read()
    const { command, preArgs } = splitUploadCommand(settings.imageCommand)
    const args = [...preArgs, ...settings.imageCommandArgs]
    const ticket = version
    running = true
    button.disabled = true
    result.textContent = ''
    try {
      const res = await testImageCommand(command, args, settings.imageCommandTimeoutMs)
      if (signal.aborted || ticket !== version) return
      if (res.ok && res.url) {
        result.textContent = t('imageTestOk', { url: res.url })
        result.dataset.invalid = 'false'
      } else {
        result.textContent = t('imageTestFailed', { error: res.error || t('imageTestNoUrl') })
        result.dataset.invalid = 'true'
      }
    } catch (error) {
      if (signal.aborted || ticket !== version) return
      result.textContent = t('imageTestFailed', { error: String(error) })
      result.dataset.invalid = 'true'
    } finally {
      running = false
      if (!signal.aborted) button.disabled = imagePipeline(form.read()).upload === 'off'
    }
  }, { signal })
  return host
}
