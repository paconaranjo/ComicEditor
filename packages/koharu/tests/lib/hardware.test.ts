import { describe, expect, it } from 'vitest'

import { listedGpus } from '@/lib/hardware'
import type { Gpu, Status } from '@koharu/ipc/protocol'

function gpu(description: string, status: Status): Gpu {
  return {
    device: {
      name: description,
      index: 0,
      description,
      backend: { kind: 'vulkan' },
      integrated: false,
    },
    status,
  }
}

const running: Status = { kind: 'running', memory: { free: 1, total: 2 } }
const usable: Status = { kind: 'usable' }
const failed: Status = { kind: 'failed', error: 'no' }
const unusable: Status = {
  kind: 'unusable',
  reason: { kind: 'driver', version: 12000, required: 13000 },
}

describe('listed GPUs', () => {
  it('lists the best usable GPU while it is getting ready', () => {
    const gpus = [gpu('CUDA0', usable), gpu('Vulkan', usable)]
    expect(listedGpus(gpus).map((g) => g.device.description)).toEqual(['CUDA0'])
  })

  it('does not list a passed-over usable GPU behind the running one', () => {
    const gpus = [gpu('RTX 4080', running), gpu('Vulkan', usable)]
    expect(listedGpus(gpus).map((g) => g.device.description)).toEqual(['RTX 4080'])
  })

  it('does not list a passed-over usable GPU behind a failed start', () => {
    const gpus = [gpu('RTX 4080', failed), gpu('Vulkan', usable), gpu('Old', unusable)]
    expect(listedGpus(gpus).map((g) => g.device.description)).toEqual(['RTX 4080', 'Old'])
  })
})
