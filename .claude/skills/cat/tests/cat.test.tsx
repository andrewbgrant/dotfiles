import { expect, mock, test } from 'claude-code/testing'

const CELL = {
  plugin: 'cat',
  component: 'BesidePrompt',
  requestId: 'beside',
  props: { maxColumns: 40, floatRows: 10, floatColumns: 80, isWorking: false, view: {} },
} as const

test('the cat plays with yarn while Claude uses tools, and purrs when clicked', async ($, on) => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'make' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...CELL, surface })
    await ui.advance(500)
    expect(await ui.find({ type: 'Text', text: /@/, in: 'cat' })).toBeDefined()

    await ui.pointer({ type: 'down', x: 3, y: 1, button: 'left', in: 'cat' })
    expect(await ui.find({ type: 'Text', text: /\^\.\^/, in: 'cat' })).toBeDefined()
    await ui.unmount()
  }
})

test('the cat reads while Claude reads', async ($, on) => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: '/a' })
  const ui = await $.ui.mount({ ...CELL, surface: 'terminal' })
  await ui.advance(500)
  expect(await ui.find({ type: 'Text', text: /\[=/, in: 'cat' })).toBeDefined()
  await ui.unmount()
})

test('a narrow prompt has no cat', async $ => {
  const ui = await $.ui.mount({ ...CELL, surface: 'terminal', props: { ...CELL.props, floatColumns: 8 } })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  await ui.unmount()
})

test('the cat shrinks to fit under the text behind it', async $ => {
  const ui = await $.ui.mount({ ...CELL, surface: 'terminal' })
  await ui.resize({ columns: 14, rows: 3 })
  const shows = async (text: RegExp) => (await ui.find({ type: 'Text', text, in: 'cat' })) !== undefined

  for (const [taken, ears, face, paws] of [
    [0, true, true, true],
    [1, true, true, false],
    [2, false, true, false],
    [3, false, false, false],
  ] as const) {
    await ui.setBeneath(taken ? [{ x: 0, y: 0, columns: 9, rows: taken, kind: 'conversation' }] : [])
    expect([await shows(/\/\\_/), await shows(/o\.o/), await shows(/\^/)]).toEqual([ears, face, paws])
  }
  await ui.unmount()
})

test('/pet hides the cat and brings it back', async ($, on) => {
  mock.store(on)
  on('command.register', () => ({ value: { command: 'pet' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const isShown of [false, true]) {
    await $.command.run({
      command: 'pet',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 80 },
    })
    const ui = await $.ui.mount({ ...CELL, surface: 'terminal' })
    expect((await ui.find({ type: 'Client' })) !== undefined).toBe(isShown)
    await ui.unmount()
  }
})
