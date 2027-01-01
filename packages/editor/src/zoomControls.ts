export interface ZoomLabels {
  hint: string
  fit: string
  zoomIn: string
  zoomOut: string
}

export function createZoomControls(root: HTMLElement) {
  const hud = document.createElement('div')
  hud.className = 'lb-hud'
  const readout = document.createElement('span')
  readout.className = 'lb-zoom-readout'
  const hint = document.createElement('span')
  hint.className = 'lb-zoom-hint'
  hud.append(readout, hint)

  const tools = document.createElement('div')
  tools.className = 'lb-tools'
  const mkBtn = (text: string, cls: string) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `lb-tool ${cls}`
    b.textContent = text
    return b
  }
  const btnOut = mkBtn('−', 'lb-tool--icon')
  const btnFit = mkBtn('', 'lb-tool--fit')
  const btnIn = mkBtn('+', 'lb-tool--icon')
  const fitLabel = document.createElement('span')
  fitLabel.className = 'lb-tool-label'
  btnFit.append(fitLabel)
  function relabel(labels: ZoomLabels) {
    hint.textContent = labels.hint
    fitLabel.textContent = labels.fit
    for (const [button, label] of [[btnOut, labels.zoomOut], [btnFit, labels.fit], [btnIn, labels.zoomIn]] as const) {
      button.setAttribute('aria-label', label)
      button.dataset.tip = label
    }
  }
  tools.append(btnOut, btnFit, btnIn)

  root.append(hud, tools)

  function display(zoom: number): void {
    readout.textContent = Math.round(zoom * 100) + '%'
    btnFit.hidden = zoom === 1
    root.dataset.zoomed = String(zoom !== 1)
  }

  function bind(zoomBy: (steps: number) => void, reset: () => void, signal: AbortSignal): void {
    btnIn.addEventListener('click', () => zoomBy(1), { signal })
    btnOut.addEventListener('click', () => zoomBy(-1), { signal })
    btnFit.addEventListener('click', reset, { signal })
  }

  return { display, relabel, bind }
}
