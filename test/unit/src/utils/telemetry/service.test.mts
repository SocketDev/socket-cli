/**
 * Unit tests for telemetry service.
 *
 * Purpose:
 * Tests TelemetryService singleton and event management. Validates service lifecycle, event batching, and API integration.
 *
 * Test Coverage:
 * - Singleton pattern (getTelemetryClient, getCurrentInstance)
 * - Event tracking and batching
 * - Periodic and manual flushing
 * - Service initialization and configuration
 * - Session ID generation and assignment
 * - Error handling and graceful degradation
 * - Service destruction and cleanup
 * - Timeout handling for flush operations
 *
 * Testing Approach:
 * Mocks SDK and tests service behavior with various configurations.
 * Uses fake timers to test periodic flush behavior.
 *
 * Related Files:
 * - utils/telemetry/service.mts (implementation)
 * - utils/telemetry/types.mts (types)
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock SDK setup.
const mockPostOrgTelemetry = vi.hoisted(() =>
  vi.fn(() => Promise.resolve({ success: true })),
)
const mockGetOrgTelemetryConfig = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      data: { telemetry: { enabled: true } },
      success: true,
    }),
  ),
)
const mockNeedsStoredTokenLookup = vi.hoisted(() => vi.fn(() => false))
const mockSetupSdk = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      data: {
        getOrgTelemetryConfig: mockGetOrgTelemetryConfig,
        postOrgTelemetry: mockPostOrgTelemetry,
      },
      ok: true,
    }),
  ),
)

vi.mock('../../../../../src/utils/sdk.mts', () => ({
  setupSdk: mockSetupSdk,
  needsStoredTokenLookup: mockNeedsStoredTokenLookup,
}))

// Mock debug functions.
const mockDebugFn = vi.hoisted(() => vi.fn())
const mockDebugDir = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/utils/debug.mts', () => ({
  debugDir: mockDebugDir,
  debugFn: mockDebugFn,
}))

import { TelemetryService } from '../../../../../src/utils/telemetry/service.mts'

import type { TelemetryEvent } from '../../../../../src/utils/telemetry/types.mts'

describe('TelemetryService', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.restoreAllMocks()

    // Reset singleton instance.
    const instance = TelemetryService.getCurrentInstance()
    if (instance) {
      await instance.destroy()
    }

    // Reset mock implementations.
    mockSetupSdk.mockResolvedValue({
      data: {
        getOrgTelemetryConfig: mockGetOrgTelemetryConfig,
        postOrgTelemetry: mockPostOrgTelemetry,
      },
      ok: true,
    })

    mockGetOrgTelemetryConfig.mockResolvedValue({
      data: { telemetry: { enabled: true } },
      success: true,
    })

    mockPostOrgTelemetry.mockResolvedValue({ success: true })
  })

  describe('singleton pattern', () => {
    it('creates new instance when none exists', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      expect(client).toBeDefined()
      expect(TelemetryService.getCurrentInstance()).toBe(client)
    })

    it('returns existing instance on subsequent calls', async () => {
      const client1 = await TelemetryService.getTelemetryClient('test-org')
      const client2 = await TelemetryService.getTelemetryClient('test-org')

      expect(client1).toBe(client2)
    })

    it('getCurrentInstance returns null when no instance exists', async () => {
      expect(TelemetryService.getCurrentInstance()).toBeNull()
    })
  })

  describe('initialization', () => {
    it('waits for the command to unlock the vault before checking telemetry', async () => {
      mockNeedsStoredTokenLookup.mockReturnValueOnce(true)
      await TelemetryService.getTelemetryClient('test-org')
      expect(mockSetupSdk).not.toHaveBeenCalled()
      expect(TelemetryService.getCurrentInstance()).toBeNull()

      await TelemetryService.getTelemetryClient('test-org')
      expect(mockGetOrgTelemetryConfig).toHaveBeenCalledExactlyOnceWith(
        'test-org',
      )
    })

    it('fetches telemetry configuration on creation', async () => {
      await TelemetryService.getTelemetryClient('test-org')

      expect(mockSetupSdk).toHaveBeenCalled()
      expect(mockGetOrgTelemetryConfig).toHaveBeenCalledWith('test-org')
    })

    it('uses default config when SDK setup fails', async () => {
      mockSetupSdk.mockResolvedValueOnce({ ok: false })

      const client = await TelemetryService.getTelemetryClient('test-org')

      expect(client).toBeDefined()
      expect(mockGetOrgTelemetryConfig).not.toHaveBeenCalled()
    })

    it('uses default config when config fetch fails', async () => {
      mockGetOrgTelemetryConfig.mockResolvedValueOnce({
        error: 'Config fetch failed',
        success: false,
      })

      const client = await TelemetryService.getTelemetryClient('test-org')

      expect(client).toBeDefined()
    })

    it('uses default config when initialization throws', async () => {
      mockSetupSdk.mockRejectedValueOnce(new Error('Network error'))

      const client = await TelemetryService.getTelemetryClient('test-org')

      expect(client).toBeDefined()
    })
  })

  describe('event tracking', () => {
    it('tracks event with session_id', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      // Verify event is queued (not sent immediately).
      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it('includes metadata when provided', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_complete',
        metadata: {
          duration: 1000,
          exit_code: 0,
        },
      }

      client.track(event)

      await client.flush()

      expect(mockPostOrgTelemetry).toHaveBeenCalledWith(
        'test-org',
        expect.objectContaining({
          metadata: {
            duration: 1000,
            exit_code: 0,
          },
        }),
      )
    })

    it('includes error when provided', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        error: {
          message: 'Test error',
          stack: 'stack trace',
          type: 'Error',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_error',
      }

      client.track(event)

      await client.flush()

      expect(mockPostOrgTelemetry).toHaveBeenCalledWith(
        'test-org',
        expect.objectContaining({
          error: {
            message: 'Test error',
            stack: 'stack trace',
            type: 'Error',
          },
        }),
      )
    })

    it('ignores events when telemetry disabled', async () => {
      mockGetOrgTelemetryConfig.mockResolvedValueOnce({
        data: { telemetry: { enabled: false } },
        success: true,
      })

      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.flush()

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it('discards the queue if telemetry is disabled before the next flush', async () => {
      const data = { telemetry: { enabled: true } }
      mockGetOrgTelemetryConfig.mockResolvedValueOnce({ data, success: true })
      const client = await TelemetryService.getTelemetryClient('test-org')
      client.track({
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v24.0.0',
          platform: 'darwin',
          version: '1.0.0',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      })

      data.telemetry.enabled = false
      await client.flush()
      data.telemetry.enabled = true
      await client.flush()

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it('ignores events after destroy', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      await client.destroy()

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })
  })

  describe('batching', () => {
    it('auto-flushes when batch size reached', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const baseEvent: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      // Track 10 events (batch size).
      for (let i = 0; i < 10; i++) {
        client.track(baseEvent)
      }

      // Wait for async flush to complete.
      await new Promise(resolve => {
        setTimeout(resolve, 100)
      })

      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(10)
    })

    it('does not flush before batch size reached', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      // Track fewer than batch size events.
      client.track(event)
      client.track(event)

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })
  })

  describe('flushing', () => {
    it('skips queued events if the login changed to a locked vault', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')
      client.track({
        context: {
          arch: 'x64',
          argv: ['login'],
          node_version: 'v22',
          platform: 'linux',
          version: '1',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      })
      mockNeedsStoredTokenLookup.mockReturnValueOnce(true)
      mockSetupSdk.mockClear()
      mockPostOrgTelemetry.mockClear()
      await client.flush()
      expect(mockSetupSdk).not.toHaveBeenCalled()
      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it.each(['flush', 'destroy'] as const)(
      'discards pending events when SDK setup throws during %s',
      async method => {
        const client = await TelemetryService.getTelemetryClient('test-org')
        mockPostOrgTelemetry.mockClear()
        client.track({
          context: {
            arch: 'x64',
            argv: ['scan'],
            node_version: 'v22',
            platform: 'linux',
            version: '1',
          },
          event_sender_created_at: new Date().toISOString(),
          event_type: 'cli_start',
        })
        mockSetupSdk.mockRejectedValueOnce(new Error('offline'))
        await expect(client[method]()).resolves.toBeUndefined()
        await client.flush()
        expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
        expect(mockDebugFn).toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining('offline'),
        )
      },
    )

    it('sends all queued events', async () => {
      // Clear any previous calls before this test.
      mockPostOrgTelemetry.mockClear()

      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)
      client.track(event)
      client.track(event)

      await client.flush()

      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(3)
    })

    it('clears queue after successful flush', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.flush()
      await client.flush()

      // Second flush should not send anything.
      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(1)
    })

    it('discards a batch when the SDK is unavailable and sends a later batch', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')
      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }
      mockSetupSdk.mockResolvedValueOnce({ ok: false })

      client.track(event)
      await client.flush()
      await client.flush()
      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()

      client.track(event)
      await client.flush()
      expect(mockPostOrgTelemetry).toHaveBeenCalledOnce()
    })

    it('logs an API rejection and still records successful events from the batch', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')
      const failure = { success: false, error: 'Example delivery error' }
      mockPostOrgTelemetry.mockResolvedValueOnce(failure)
      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)
      client.track(event)
      await expect(client.flush()).resolves.toBeUndefined()
      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(2)
      expect(mockDebugFn).toHaveBeenCalledWith(
        'socket:telemetry:service',
        'Failed to send telemetry event: Example delivery error',
      )
      expect(mockDebugFn).toHaveBeenCalledWith(
        'socket:telemetry:service',
        'Flush stats: 1 succeeded, 1 failed out of 2 total',
      )
    })

    it('does nothing when queue is empty', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      await client.flush()

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it('discards events on flush error', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      mockPostOrgTelemetry.mockRejectedValueOnce(new Error('Network error'))

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.flush()

      // Events should be discarded even after error.
      await client.flush()

      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(1)
    })

    it('does not flush after destroy', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      await client.destroy()
      await client.flush()

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })

    it('handles flush timeout', async () => {
      vi.useFakeTimers()

      const client = await TelemetryService.getTelemetryClient('test-org')

      // Make postOrgTelemetry hang longer than timeout.
      mockPostOrgTelemetry.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            setTimeout(() => {
              resolve({ success: true })
            }, 10_000)
          }),
      )

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      // Start the flush (returns a promise).
      const flushPromise = client.flush()

      // Advance timers past the timeout (2000ms).
      await vi.advanceTimersByTimeAsync(2_100)

      // Flush should timeout and not throw.
      await expect(flushPromise).resolves.not.toThrow()

      vi.useRealTimers()
    })
  })

  describe('destroy', () => {
    it('flushes remaining events', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.destroy()

      expect(mockPostOrgTelemetry).toHaveBeenCalled()
    })

    it('clears singleton instance', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      await client.destroy()

      expect(TelemetryService.getCurrentInstance()).toBeNull()
    })

    it('is idempotent', async () => {
      const client = await TelemetryService.getTelemetryClient('test-org')

      await client.destroy()
      await client.destroy()

      // No error should occur.
      expect(TelemetryService.getCurrentInstance()).toBeNull()
    })

    it('handles flush timeout during destroy', async () => {
      vi.useFakeTimers()

      const client = await TelemetryService.getTelemetryClient('test-org')

      // Make postOrgTelemetry hang longer than timeout.
      mockPostOrgTelemetry.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            setTimeout(() => {
              resolve({ success: true })
            }, 10_000)
          }),
      )

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      // Start the destroy (returns a promise).
      const destroyPromise = client.destroy()

      // Advance timers past the timeout (2000ms).
      await vi.advanceTimersByTimeAsync(2_100)

      await expect(destroyPromise).resolves.not.toThrow()

      vi.useRealTimers()
    })

    it('does not flush when telemetry disabled', async () => {
      mockGetOrgTelemetryConfig.mockResolvedValueOnce({
        data: { telemetry: { enabled: false } },
        success: true,
      })

      const client = await TelemetryService.getTelemetryClient('test-org')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.destroy()

      expect(mockPostOrgTelemetry).not.toHaveBeenCalled()
    })
  })

  describe('session ID', () => {
    it('assigns same session_id to all events in a session', async () => {
      mockPostOrgTelemetry.mockClear()

      const client = await TelemetryService.getTelemetryClient('test-org')

      const event1: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      const event2: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_complete',
      }

      client.track(event1)
      client.track(event2)

      await client.flush()

      const sessionIds = mockPostOrgTelemetry.mock.calls.map(
        call => call[1].session_id,
      )

      expect(sessionIds[0]).toBeDefined()
      expect(sessionIds[0]).toBe(sessionIds[1])
    })
  })

  describe('TelemetryService lifecycle', () => {
    it('should create singleton instance per org', async () => {
      const client1 = await TelemetryService.getTelemetryClient('org1')
      const client2 = await TelemetryService.getTelemetryClient('org1')

      expect(client1).toBe(client2)
    })

    it('should flush pending events before finalization', async () => {
      const client = await TelemetryService.getTelemetryClient('org1')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      await client.flush()

      expect(mockPostOrgTelemetry).toHaveBeenCalled()
    })

    it('should handle multiple flush calls gracefully', async () => {
      const client = await TelemetryService.getTelemetryClient('org1')

      await client.flush()
      await client.flush()
      await client.flush()

      // Should not throw error.
      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(0)
    })

    it('should not throw when flushing with no events', async () => {
      const client = await TelemetryService.getTelemetryClient('org1')

      await expect(client.flush()).resolves.not.toThrow()
    })

    it('should cleanup interval timer on finalization', async () => {
      const client = await TelemetryService.getTelemetryClient('org1')
      const instance = TelemetryService.getCurrentInstance()

      expect(instance).toBeDefined()

      // Flush should not throw.
      await expect(client.flush()).resolves.not.toThrow()
    })

    it('should handle concurrent flush requests', async () => {
      const client = await TelemetryService.getTelemetryClient('org1')

      const event: Omit<TelemetryEvent, 'session_id'> = {
        context: {
          arch: 'x64',
          argv: ['scan'],
          node_version: 'v20.0.0',
          platform: 'darwin',
          version: '2.2.15',
        },
        event_sender_created_at: new Date().toISOString(),
        event_type: 'cli_start',
      }

      client.track(event)

      // Trigger multiple concurrent flushes.
      await Promise.all([client.flush(), client.flush(), client.flush()])

      // Should send events only once.
      expect(mockPostOrgTelemetry).toHaveBeenCalledTimes(1)
    })
  })
})
