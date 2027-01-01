import { View } from 'phoria2'
import { chart } from 'phoria2/charts'

const view = new View({ canvas: '#scene', orbit: true, background: '#1c1c22' })
const input = document.querySelector('input')
const problem = document.querySelector('output')

// fn as text: the chart is now nothing but data, so it can be typed, saved or sent from a server response.
// A range's ends can be formulas too
const plot = view.scene.add(chart({ mark: 'surface', fn: input.value, x: ['-pi', 'pi'], z: ['-pi', 'pi'] }))

// a new formula as it is typed
input.addEventListener('input', () => {
  try {
    plot.update({ fn: input.value })
    problem.textContent = ''
  } catch (e) {
    problem.textContent = e.message
  }
})
