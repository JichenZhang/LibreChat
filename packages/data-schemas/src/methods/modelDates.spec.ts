import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModelObservationModel } from '~/models/modelObservation';
import { createModelDateMethods } from './modelDates';

describe('model observation history', () => {
  let db: MongoMemoryServer;
  beforeAll(async () => {
    db = await MongoMemoryServer.create();
    createModelObservationModel(mongoose);
    await mongoose.connect(db.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await db.stop();
  });

  it('keeps the minimum under concurrent writes and rediscovery, scoped by tenant and endpoint', async () => {
    const { observeModels } = createModelDateMethods(mongoose);
    await Promise.all(
      [20, 30, 10].map((at) => observeModels('a', 'Mirror', ['sol', 'astra', 'astra'], at)),
    );
    await observeModels('a', 'Mirror', ['sol'], 42);
    await observeModels('a', 'Mirror', ['astra', 'terra'], 52);
    await observeModels('a', 'Other', ['astra'], 99);
    await observeModels('b', 'Mirror', ['astra'], 70);
    await mongoose.disconnect();
    await mongoose.connect(db.getUri());
    const { readModelDates } = createModelDateMethods(mongoose);
    expect(await readModelDates('a', 'Mirror', ['sol', 'astra', 'terra'])).toEqual({
      sol: 10,
      astra: 10,
      terra: 52,
    });
    expect(await readModelDates('a', 'Mirror', ['sol', 'missing'])).toEqual({ sol: 10 });
    expect(await readModelDates('a', 'Other', ['astra'])).toEqual({ astra: 99 });
    expect(await readModelDates('b', 'Mirror', ['astra'])).toEqual({ astra: 70 });
    expect(await readModelDates(undefined, 'Mirror', ['astra'])).toEqual({});
  });
});
