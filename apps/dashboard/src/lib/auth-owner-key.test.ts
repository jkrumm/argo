import { beforeEach, describe, expect, it } from 'bun:test'
import { useAuthStore } from './auth'

describe('the cleanup owner key', () => {
  beforeEach(() => useAuthStore.getState().clearOwnerKey())

  it('is dropped when the API refuses it, and the prompt says so', () => {
    useAuthStore.getState().setOwnerKey('first')
    useAuthStore.getState().refuseOwnerKey('first')
    expect(useAuthStore.getState()).toMatchObject({ ownerKey: null, ownerKeyRefused: true })
  })

  it('keeps a newer key when a late answer refuses the old one', () => {
    useAuthStore.getState().setOwnerKey('second')
    useAuthStore.getState().refuseOwnerKey('first')
    expect(useAuthStore.getState()).toMatchObject({ ownerKey: 'second', ownerKeyRefused: false })
  })
})
