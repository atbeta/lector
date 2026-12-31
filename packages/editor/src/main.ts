import { detectEnv, notifyWebviewReady, shellAssetResolver } from '@lector/shell-web'
import { setAssetResolver } from './asset.ts'
import { startEditorApp } from './editorApp.ts'
import { installGlobalErrorReporting } from './errorReporting.ts'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/source-serif-4'
import './styles/app.css'

// 控制器构造失败也要有日志。WebView2 就绪后立即让壳重新置顶 Snap 覆盖层。
installGlobalErrorReporting()
void notifyWebviewReady()
if (detectEnv() === 'shell') setAssetResolver(shellAssetResolver)

void startEditorApp(document.getElementById('content')!)
