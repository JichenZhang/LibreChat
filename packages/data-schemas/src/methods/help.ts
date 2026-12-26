import type {
  HelpApprovedExport,
  HelpContext,
  HelpTurnContext,
  HelpEvidence,
} from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { IConversation, IMongoFile } from '~/types';

export interface HelpSourceMessage {
  messageId: string;
  parentMessageId?: string;
  text: string;
  isCreatedByUser?: boolean;
  updatedAt?: Date;
  truncated: boolean;
}
export interface HelpChatMethods {
  ownsHelpWork(user: string, conversationId: string): Promise<boolean>;
  retainHelpPage(
    user: string,
    conversationId: string,
    messageId: string,
    evidence: HelpEvidence[],
  ): Promise<boolean>;
  readHelpTurnContext(
    user: string,
    conversationId: string,
    ids: string[],
  ): Promise<HelpTurnContext | null>;
  bindHelpTurnContext(
    user: string,
    conversationId: string,
    messageId: string,
    value: HelpTurnContext,
  ): Promise<HelpTurnContext>;
  ensureHelpChat(
    user: string,
    conversationId: string,
    preset: Record<string, unknown>,
  ): Promise<boolean>;
  readHelpChat(
    user: string,
    conversationId: string,
  ): Promise<{
    gardenHelpWorkId?: string;
    gardenHelpContext?: HelpContext;
    gardenHelpExports?: HelpApprovedExport[];
  } | null>;
  replaceHelpContext(
    user: string,
    conversationId: string,
    context: HelpContext | null,
  ): Promise<boolean>;
  retainHelpExport(
    user: string,
    conversationId: string,
    value: HelpApprovedExport,
  ): Promise<boolean>;
  releaseHelpExport(user: string, conversationId: string, submissionId: string): Promise<void>;
  readHelpSources(
    user: string,
    conversationId: string,
    ids: string[],
  ): Promise<HelpSourceMessage[]>;
  readHelpAttachment(
    user: string,
    conversationId: string,
    messageId: string,
    fileId: string,
    includeContent?: boolean,
  ): Promise<IMongoFile | null>;
  readHelpBranchIds(
    user: string,
    conversationId: string,
    leaf: string,
    count?: number,
  ): Promise<string[]>;
}

/** Private context/approval state lives on its native chat and is deleted with that chat. */
export function createHelpChatMethods(mongoose: typeof import('mongoose')): HelpChatMethods {
  const conversations = () => mongoose.models.Conversation as Model<IConversation>;
  return {
    async ownsHelpWork(user, conversationId) {
      return !!(await conversations().exists({ user, conversationId, gardenHelp: { $ne: true } }));
    },
    async retainHelpPage(user, conversationId, messageId, evidence) {
      const result = await mongoose.models.Message.updateOne(
        {
          user,
          conversationId,
          messageId,
          'metadata.gardenHelpContext.context.selection.kind': 'chat',
        },
        { $push: { 'metadata.gardenHelpContext.earlier': { $each: evidence } } },
        { timestamps: false },
      );
      return result.matchedCount === 1;
    },
    async readHelpTurnContext(user, conversationId, ids) {
      const rows = await mongoose.models.Message.find({
        user,
        conversationId,
        $or: [
          { messageId: { $in: ids } },
          { 'metadata.gardenHelpContext.origin_message_id': { $in: ids } },
        ],
        'metadata.gardenHelpContext': { $exists: true },
      })
        .select('messageId metadata.gardenHelpContext')
        .lean();
      const byId = new Map(
        rows.flatMap((row) => [
          [row.messageId, row.metadata.gardenHelpContext],
          [row.metadata.gardenHelpContext.origin_message_id, row.metadata.gardenHelpContext],
        ]),
      );
      return ids.map((id) => byId.get(id)).find((value) => value != null) ?? null;
    },
    async bindHelpTurnContext(user, conversationId, messageId, value) {
      // This is the already authenticated personal Help conversation. Native saves
      // subsequently fill the same row; metadata is never taken from the browser.
      if (!(await conversations().exists({ user, conversationId, gardenHelp: true })))
        throw new Error('UNAUTHENTICATED');
      const existing = await this.readHelpTurnContext(user, conversationId, [messageId]);
      if (existing) return existing;
      try {
        await mongoose.models.Message.updateOne(
          { user, conversationId, messageId, 'metadata.gardenHelpContext': { $exists: false } },
          {
            $set: { 'metadata.gardenHelpContext': value },
            $setOnInsert: { user, conversationId, messageId, isCreatedByUser: true },
          },
          { upsert: true },
        );
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        const winner = await this.readHelpTurnContext(user, conversationId, [messageId]);
        if (!winner) throw error;
        return winner;
      }
      return value;
    },
    async readHelpAttachment(user, conversationId, messageId, fileId, includeContent = false) {
      if (!(await conversations().exists({ user, conversationId }))) return null;
      if (
        !(await mongoose.models.Message.exists({
          user,
          conversationId,
          messageId,
          'files.file_id': fileId,
        }))
      )
        return null;
      const file = await (mongoose.models.File as Model<IMongoFile>)
        .findOne({
          user: new mongoose.Types.ObjectId(user),
          file_id: fileId,
          $and: [
            { $or: [{ expiredAt: null }, { expiredAt: { $gt: new Date() } }] },
            { $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] },
          ],
        })
        .select('user tenantId file_id filename filepath storageKey source type bytes updatedAt')
        .lean<IMongoFile | null>();
      if (file?.source === 'text' && includeContent) {
        // Do not materialize stored extracts for metadata-only selections or above the package ceiling.
        const [row] = await mongoose.models.File.aggregate<{ text: string }>([
          {
            $match: {
              _id: file._id,
              user: new mongoose.Types.ObjectId(user),
              $expr: { $lte: [{ $strLenBytes: { $ifNull: ['$text', ''] } }, 2097152] },
            },
          },
          { $project: { _id: 0, text: 1 } },
        ]);
        if (!row || typeof row.text !== 'string') return null;
        file.text = row.text;
      }
      return file;
    },
    async readHelpBranchIds(user, conversationId, leaf, count) {
      if (!leaf) return [];
      // Insertion order is not branch order. A delayed parent can even be newer than its child.
      const ids = new Set<string>();
      const parents = new Map<string, string>();
      let next: string | undefined = leaf;
      const rows = mongoose.models.Message.find({ user, conversationId })
        .select('-_id messageId parentMessageId')
        .sort({ createdAt: -1, _id: -1 })
        .lean()
        .cursor();
      for await (const row of rows) {
        parents.set(row.messageId, row.parentMessageId);
        while (next && parents.has(next) && !ids.has(next)) {
          ids.add(next);
          next = parents.get(next);
          if (count && ids.size === count) break;
        }
        if (
          !next ||
          next === '00000000-0000-0000-0000-000000000000' ||
          ids.has(next) ||
          (count && ids.size === count)
        )
          break;
      }
      return [...ids];
    },
    async ensureHelpChat(user, conversationId, preset) {
      try {
        const inserted = await conversations().updateOne(
          { user, conversationId },
          {
            $setOnInsert: {
              ...preset,
              user,
              conversationId,
              gardenHelp: true,
              title: 'Garden Help',
            },
          },
          { upsert: true },
        );
        return inserted.upsertedCount === 1;
      } catch (error) {
        // Concurrent tabs can race the unique current-user Help chat upsert.
        if (
          (error as { code?: number }).code !== 11000 ||
          !(await conversations().exists({ user, conversationId, gardenHelp: true }))
        )
          throw error;
        return false;
      }
    },
    async readHelpChat(user, conversationId) {
      return conversations()
        .findOne({ user, conversationId, gardenHelp: true })
        .select('gardenHelpWorkId gardenHelpContext gardenHelpExports')
        .lean();
    },
    async replaceHelpContext(user, conversationId, context) {
      const result = await conversations().updateOne(
        { user, conversationId, gardenHelp: true },
        context ? { $set: { gardenHelpContext: context } } : { $unset: { gardenHelpContext: 1 } },
      );
      return result.matchedCount === 1;
    },
    async retainHelpExport(user, conversationId, value) {
      const result = await conversations().updateOne(
        {
          user,
          conversationId,
          gardenHelp: true,
          'gardenHelpExports.submission_id': { $ne: value.submission_id },
          // Three unresolved 2 MiB exports plus bounded context stay below Mongo's document limit.
          'gardenHelpExports.2': { $exists: false },
        },
        { $push: { gardenHelpExports: value } },
      );
      if (result.matchedCount === 1) return true;
      const existing = await conversations()
        .findOne({
          user,
          conversationId,
          gardenHelp: true,
          gardenHelpExports: {
            $elemMatch: {
              submission_id: value.submission_id,
              sha256: value.sha256,
              action_id: value.action_id,
              tool_call_id: value.tool_call_id,
            },
          },
        })
        .select('_id')
        .lean();
      return existing != null;
    },
    async releaseHelpExport(user, conversationId, submissionId) {
      await conversations().updateOne(
        { user, conversationId, gardenHelp: true },
        {
          $pull: { gardenHelpExports: { submission_id: submissionId } },
        },
      );
    },
    async readHelpSources(user, conversationId, ids) {
      if (ids.length === 0 || ids.length > 16 || new Set(ids).size !== ids.length) return [];
      const owner = await conversations().exists({ user, conversationId });
      if (!owner) return [];
      // Bound in Mongo, before materializing messages or their tool/attachment payloads.
      const text = {
        $cond: [
          { $ne: [{ $ifNull: ['$text', ''] }, ''] },
          '$text',
          {
            $reduce: {
              input: {
                $filter: {
                  input: { $ifNull: ['$content', []] },
                  as: 'part',
                  cond: { $eq: ['$$part.type', 'text'] },
                },
              },
              initialValue: '',
              in: {
                $concat: [
                  '$$value',
                  {
                    $cond: [
                      { $eq: [{ $type: '$$this.text' }, 'string'] },
                      '$$this.text',
                      { $ifNull: ['$$this.text.value', ''] },
                    ],
                  },
                  '\n',
                ],
              },
            },
          },
        ],
      };
      return mongoose.models.Message.aggregate<HelpSourceMessage>([
        { $match: { user, conversationId, messageId: { $in: ids } } },
        { $limit: 16 },
        {
          $project: {
            _id: 0,
            messageId: 1,
            parentMessageId: 1,
            isCreatedByUser: 1,
            updatedAt: 1,
            text: { $substrCP: [text, 0, 16384] },
            truncated: { $gt: [{ $strLenCP: text }, 16384] },
          },
        },
      ]);
    },
  };
}
