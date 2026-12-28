'use client'

interface Props {
  zoom: number
  onZoomChange: (z: number) => void
  showDimensions: boolean
  onShowDimensionsChange: (v: boolean) => void
  /** Reset the view to fit the whole room. */
  onZoomToFit?: () => void
  /** Fit the current selection into the viewport. */
  onZoomToSelection?: () => void
  canZoomToSelection?: boolean
  /** Toggle left-drag panning (Space still pans temporarily). */
  panMode?: boolean
  onPanModeChange?: (v: boolean) => void
}

export function FloorplanToolbar({
  zoom,
  onZoomChange,
  showDimensions,
  onShowDimensionsChange,
  onZoomToFit,
  onZoomToSelection,
  canZoomToSelection = false,
  panMode = false,
  onPanModeChange,
}: Props) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-1">
        <span className="font-mono text-xs text-grey-light">ZOOM</span>
        <input type="range" min={0.2} max={5} step={0.1} value={zoom}
          onChange={(e) => onZoomChange(parseFloat(e.target.value))}
          className="w-16 accent-white" />
        <span className="font-mono text-xs text-grey-light w-10">{Math.round(zoom * 100)}%</span>
      </div>
      {onZoomToFit && (
        <button onClick={onZoomToFit} title="Zoom to fit the room"
          className="font-mono text-xs uppercase px-2 py-1 border border-grey-mid text-grey-light hover:border-white">
          FIT
        </button>
      )}
      {onZoomToSelection && (
        <button onClick={onZoomToSelection} disabled={!canZoomToSelection}
          title="Zoom to selection"
          className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
            canZoomToSelection
              ? 'border-grey-mid text-grey-light hover:border-white'
              : 'border-grey-mid text-grey-light/40 cursor-not-allowed'
          }`}>
          SEL
        </button>
      )}
      {onPanModeChange && (
        <button onClick={() => onPanModeChange(!panMode)} title="Pan mode (or hold Space and drag)"
          className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
            panMode ? 'border-accent text-accent bg-accent/10' : 'border-grey-mid text-grey-light hover:border-white'
          }`}>
          PAN
        </button>
      )}
      <button onClick={() => onShowDimensionsChange(!showDimensions)}
        className={`font-mono text-xs uppercase px-2 py-1 border transition-colors ${
          showDimensions ? 'border-accent text-accent bg-accent/10' : 'border-grey-mid text-grey-light hover:border-white'
        }`}>
        {showDimensions ? '[x]' : '[ ]'} DIM
      </button>
    </div>
  )
}
