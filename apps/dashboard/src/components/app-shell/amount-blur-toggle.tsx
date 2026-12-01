import { ActionIcon, Tooltip } from '@mantine/core'
import { IconEye, IconEyeOff } from '@tabler/icons-react'
import { useEffect } from 'react'
import { BLUR_ATTR, TOGGLE_EVENT, useBlurAmounts, watchAmounts } from '../../lib/amount-blur'
import '../../lib/amount-blur.css'

/**
 * Mounted once in the shell: applies the privacy screen to the whole document and answers the
 * keyboard command. Renders nothing.
 */
export function AmountBlurHost() {
  const [blurred, setBlurred] = useBlurAmounts()

  useEffect(() => {
    if (!blurred) return
    const root = document.documentElement
    root.setAttribute(BLUR_ATTR, '')
    const stop = watchAmounts(document.body)
    return () => {
      root.removeAttribute(BLUR_ATTR)
      stop()
    }
  }, [blurred])

  useEffect(() => {
    const toggle = () => setBlurred(!blurred)
    window.addEventListener(TOGGLE_EVENT, toggle)
    return () => window.removeEventListener(TOGGLE_EVENT, toggle)
  }, [blurred, setBlurred])

  return null
}

/** The shell's switch for the privacy screen: blurs every money figure, off by default. */
export function AmountBlurToggle() {
  const [blurred, setBlurred] = useBlurAmounts()
  const label = blurred ? 'Show amounts' : 'Blur amounts'
  return (
    <Tooltip label={`${label} (Mod+Shift+K)`}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={label}
        aria-pressed={blurred}
        onClick={() => setBlurred(!blurred)}
      >
        {blurred ? <IconEyeOff size={18} /> : <IconEye size={18} />}
      </ActionIcon>
    </Tooltip>
  )
}
