import { strengthStoreContract } from '../test/strength-store-contract.js'
import { fakeStrength } from './fake-strength.js'

strengthStoreContract('fake strength stores', async (seed) => fakeStrength(seed))
