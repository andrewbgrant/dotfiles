import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { catWidth, workFor } from './cat'
import type { CatMood, CatSignals } from '../types'

const signals = atom({ plugin: 'cat', key: 'signals' } as const, {
  isRunning: false,
  toolsRunning: 0,
  lastTool: 0,
  work: 'play',
  workSince: 0,
  lastKey: 0,
  lastActive: Date.now(),
  reaction: { mood: 'idle', until: 0 },
} as CatSignals)

const isHidden = atom({ plugin: 'cat', key: 'isHidden' } as const, false)

const reaction = (mood: CatMood, milliseconds: number) => ({
  lastActive: Date.now(),
  reaction: { mood, until: Date.now() + milliseconds },
})

function change($: EngineInterface, fn: (now: CatSignals) => Partial<CatSignals>) {
  return update($, signals, now => ({ ...now, ...fn(now) }))
}

export const register: Register = on => {
  let lastKeyWritten = 0

  // The store keeps the choice across sessions; the state redraws the cat.
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'pet', description: 'Show or hide the cat' })
    const stored = (await $.store.get('isHidden')) === true
    await update($, isHidden, () => stored)
    return next(e)
  })

  on('command.run', { command: 'pet' }, async $ => {
    const next = !(await read($, isHidden))
    await update($, isHidden, () => next)
    await $.store.set('isHidden', next)
    return { text: next ? 'The cat is hidden. Run /pet to bring it back.' : 'The cat is back.' }
  })

  on('prompt.edit', async ($, e, next) => {
    const now = Date.now()
    // Each write redraws the cat, so a burst of typing writes about once a second.
    if (now - lastKeyWritten > 1000) {
      lastKeyWritten = now
      await change($, () => ({ lastKey: now, lastActive: now }))
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) await change($, () => ({ isRunning: true, toolsRunning: 0 }))
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await change($, now => ({
      toolsRunning: now.toolsRunning + 1,
      ...workFor(now, e.tool, e.tool === 'Bash' ? e.command : undefined, Date.now()),
    }))
    let isError = true
    try {
      const result = await next(e)
      isError = result.deny !== undefined || result.isError === true
      return result
    } finally {
      await change($, now => ({
        toolsRunning: Math.max(0, now.toolsRunning - 1),
        lastTool: Date.now(),
        ...(isError ? reaction('startled', 1500) : {}),
      }))
    }
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      const mood = e.reason === 'answer' ? 'happy' : e.isAborted ? 'grumpy' : 'startled'
      await change($, () => ({ isRunning: false, ...reaction(mood, 4000) }))
    }
    return next(e)
  })

  // Floats from a cell of no width: a row of the AbovePrompt band would bring Claude Code's `[-]` and its margin.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    // Only these two surfaces draw a Client.
    const canDraw = e.surface === 'terminal' || e.surface === 'desktop'
    if (!canDraw || e.props.floatColumns < catWidth || (await read($, isHidden))) return next(e)
    const { Box, Client } = $.ui.resolve(e)
    return (
      <Box width={0}>
        <Box position="absolute" anchor="above" right={0} width={catWidth} height={3}>
          <Client key="cat" module="./sprite.tsx" props={await read($, signals)} width={catWidth} height={3} />
        </Box>
      </Box>
    )
  })
}
