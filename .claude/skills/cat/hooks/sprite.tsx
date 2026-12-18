import type { ClientModule } from 'claude-code'

import { catFrame, catParts, catTickMilliseconds, catWidth, moodAt } from './cat'
import type { CatMood, CatSignals } from '../types'

type Pose = { mood: CatMood; age: number; pettedUntil: number }

const Sprite: ClientModule<CatSignals, Pose> = (signals, surface) => {
  const { Box, Text } = surface.elements
  latest = signals
  const pose = surface.state ?? { mood: 'idle', age: 0, pettedUntil: 0 }

  if (surface.state === undefined) {
    surface.setState(pose)
    surface.every(catTickMilliseconds, () => {
      if (!surface.isWindowFocused) return
      const current = surface.state ?? pose
      const now = Date.now()
      const mood = now < current.pettedUntil ? 'petted' : moodAt(latest, now)
      surface.setState({ ...current, mood, age: mood === current.mood ? current.age + 1 : 0 })
    })
    surface.onPointer(event => {
      if (event.type !== 'down') return
      surface.setState({ mood: 'petted', age: 0, pettedUntil: Date.now() + 3000 })
    })
  }

  // Where text is in the way, the cat shrinks to its ears and face, then its face.
  const taken = Math.ceil(Math.max(0, ...surface.beneath.map(shape => shape.y + shape.rows)))
  const rows = catFrame(pose.mood, surface.isMotionReduced ? 2 : pose.age)
  // A sleeping cat has a row of z's on top.
  const peeking = rows[0]?.includes('_') ? rows.slice(0, 2) : rows.slice(1)
  const shown = [rows, peeking, peeking.slice(1), []][Math.min(taken, 3)] ?? []

  return (
    <Box flexDirection="column" width={catWidth} height={3} justifyContent="flex-end">
      {shown.map(row => (
        <Text color="#ff8fc7">
          {catParts(row).map((part, i) => (i % 2 ? <Text color="#ffd27d">{part}</Text> : part))}
        </Text>
      ))}
    </Box>
  )
}

/** The newest props: the timer is started once, on the first call. */
let latest: CatSignals

export default Sprite
