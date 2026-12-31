const { CHAT_ID, THREAD_TYPES, sendMessage } = require('../../utils/chat');
const { TAO_VOTE } = require('../../utils/messages');
const { requireAdmin } = require('../../utils/permissions');
const { toEntry } = require('../../utils/team-member');
const {
  getSelectedVoteOption,
  isComingVote,
  isComingVoteOption,
} = require('../../../shared/vote-options');

const bot = require('../../telegram-client');

const voteCommand = ({
  members,
  getActiveVote,
  setActiveVote,
  getLatestActiveVote = getActiveVote,
  persistActiveVote = setActiveVote,
  registerCreateCommand = true,
  registerCountCommand = true,
  registerClearCommand = true,
  registerSyncCommand = true,
}) => {
  const registerCreateHandler = (pattern, handler) => {
    if (registerCreateCommand) {
      bot.onText(pattern, handler);
    }
  };
  const registerCountHandler = (pattern, handler) => {
    if (registerCountCommand) {
      bot.onText(pattern, handler);
    }
  };
  const registerClearHandler = (pattern, handler) => {
    if (registerClearCommand) {
      bot.onText(pattern, handler);
    }
  };
  const registerSyncHandler = (pattern, handler) => {
    if (registerSyncCommand) {
      bot.onText(pattern, handler);
    }
  };

  bot.on('poll_answer', async pollAnswer => {
    console.log('📊 [taovote] Poll answer received:', {
      pollId: pollAnswer.poll_id,
      userId: pollAnswer.user.id,
      userName: pollAnswer.user.first_name || pollAnswer.user.username,
      options: pollAnswer.option_ids,
    });

    try {
      const activeVote = await getLatestActiveVote();
      if (!activeVote) {
        console.log('⚠️ [taovote] No active vote, ignoring poll answer');
        return;
      }

      if (pollAnswer.poll_id !== activeVote.id) {
        console.log('⚠️ [taovote] Poll ID mismatch, ignoring poll answer');
        return;
      }

      const userId = pollAnswer.user.id;
      const voterKey = String(userId);
      const userName =
        pollAnswer.user.first_name || pollAnswer.user.username || 'Unknown';
      const voterEntry = {
        id: userId,
        name: userName,
        options: pollAnswer.option_ids,
      };
      const nextActiveVote = {
        ...activeVote,
        votes: {
          ...(activeVote.votes || {}),
          [voterKey]: voterEntry,
        },
      };

      nextActiveVote.totalVoters = Object.values(nextActiveVote.votes).filter(
        isComingVote
      ).length;

      await persistActiveVote(nextActiveVote, {
        expectedActiveVoteId: activeVote.id,
        vote: { key: voterKey, value: voterEntry },
      });

      console.log(
        `✅ [taovote] Vote recorded for ${userName}, total voters: ${nextActiveVote.totalVoters}`
      );
    } catch (error) {
      console.error('❌ [taovote] Failed to persist poll answer:', error);
    }
  });

  registerCreateHandler(/^\/taovote$/, msg => {
    sendMessage({
      msg,
      type: 'DEFAULT',
      message: TAO_VOTE.instruction,
      options: {
        parse_mode: 'Markdown',
      },
    });
  });

  registerCreateHandler(/^\/taovote\s+(.+)$/, async (msg, match) => {
    if (!requireAdmin(msg)) {
      return;
    }
    const question = match[1].trim();

    if (!question) {
      sendMessage({
        msg,
        type: 'DEFAULT',
        message: TAO_VOTE.shortInstruction,
      });
      return;
    }

    if (getActiveVote()) {
      sendMessage({
        msg,
        type: 'DEFAULT',
        message: TAO_VOTE.voteExists,
      });
      return;
    }

    // Fixed options with values: 0, +1, +2, +3, +4
    const options = ['0', '+1', '+2', '+3', '+4'];

    console.log(`📊 [taovote] Creating poll: "${question}"`);

    bot
      .sendPoll(CHAT_ID, question, options, {
        message_thread_id: THREAD_TYPES.ANNOUNCEMENT,
        is_anonymous: false,
        allows_multiple_answers: false,
        explanation: `${TAO_VOTE.explanation} ${msg.from.first_name || msg.from.username || 'Unknown'}`,
      })
      .then(pollMessage => {
        const voteId = pollMessage.poll.id;
        setActiveVote({
          id: voteId,
          question,
          options,
          chatId: msg.chat.id,
          messageId: pollMessage.message_id,
          createdBy: msg.from.first_name || msg.from.username || 'Unknown',
          createdAt: new Date().toISOString(),
          totalVoters: 0,
          votes: {},
        });
        console.log(`✅ [taovote] Poll created successfully, ID: ${voteId}`);
      })
      .catch(error => {
        console.error('❌ [taovote] Error creating vote:', error.message);
        console.error('Error details:', error);
        sendMessage({
          msg,
          type: 'DEFAULT',
          message: TAO_VOTE.error,
        });
      });
  });

  registerClearHandler(/^\/clearvote$/, msg => {
    if (!requireAdmin(msg)) {
      return;
    }
    const activeVote = getActiveVote();
    if (!activeVote) {
      sendMessage({
        msg,
        type: 'DEFAULT',
        message: TAO_VOTE.noVoteToClear,
      });
      return;
    }

    console.log(`🗑️ [taovote] Clearing vote: "${activeVote.question}"`);
    setActiveVote(null);

    sendMessage({
      msg,
      type: 'DEFAULT',
      message: TAO_VOTE.clearSuccess,
    });
  });

  registerCountHandler(/^\/demvote$/, msg => {
    const activeVote = getActiveVote();
    if (!activeVote) {
      sendMessage({
        msg,
        type: 'DEFAULT',
        message: TAO_VOTE.noVoteToCount,
      });
      return;
    }

    console.log(`📊 [taovote] Counting votes for: "${activeVote.question}"`);

    sendMessage({
      msg,
      type: 'MAIN',
      message: TAO_VOTE.buildVoteResult(activeVote),
      options: {
        parse_mode: 'Markdown',
      },
    });
  });

  registerSyncHandler(/^\/sync$/, msg => {
    if (!requireAdmin(msg)) {
      return;
    }

    const activeVote = getActiveVote();
    if (!activeVote) {
      sendMessage({
        msg,
        type: 'DEFAULT',
        message: TAO_VOTE.noVoteToSync,
      });
      return;
    }

    console.log(`🔄 [sync] Syncing voters from poll: "${activeVote.question}"`);

    const voters = Object.values(activeVote.votes);
    const comingVoters = voters.filter(isComingVote);
    let addedCount = 0;
    let skippedCount = 0;
    const addedNames = [];
    const skippedNames = [];

    voters.forEach(voter => {
      const userId = voter.id;
      const userName = voter.name;
      const voteOption = getSelectedVoteOption(voter);

      // Only +1 through +4 mean coming. 0, retracted, or malformed votes are skipped.
      if (!isComingVoteOption(voteOption)) {
        console.log(`⏭️ [sync] Skipped ${userName} (not coming)`);
        return;
      }

      // Add the main voter
      if (members.has(userId)) {
        skippedCount++;
        skippedNames.push(userName);
        console.log(`⏭️ [sync] Skipped ${userName} (already in bench)`);
      } else {
        members.set(userId, toEntry(userName, userId));
        addedCount++;
        addedNames.push(userName);
        console.log(`✅ [sync] Added ${userName} to bench`);
      }

      // If they voted for +2, +3, or +4, add their friends
      // +2 = 2 total people (voter + 1 friend)
      // +3 = 3 total people (voter + 2 friends)
      // +4 = 4 total people (voter + 3 friends)
      if (voteOption >= 2) {
        const friendsCount = voteOption - 1; // Subtract 1 because the voter is already counted
        console.log(
          `👥 [sync] ${userName} voted +${voteOption}, adding ${friendsCount} friend(s)`
        );

        for (let i = 1; i <= friendsCount; i++) {
          const friendName = `${userName} ${i}`;
          const friendId = `${userId}_friend_${i}`; // Create a unique ID for each friend

          if (members.has(friendId)) {
            skippedCount++;
            skippedNames.push(friendName);
            console.log(`⏭️ [sync] Skipped ${friendName} (already in bench)`);
          } else {
            members.set(friendId, toEntry(friendName));
            addedCount++;
            addedNames.push(friendName);
            console.log(`✅ [sync] Added friend ${friendName} to bench`);
          }
        }
      }
    });

    sendMessage({
      msg,
      type: 'ANNOUNCEMENT',
      message: TAO_VOTE.buildSyncSummary({
        question: activeVote.question,
        totalVoters: comingVoters.length,
        addedCount,
        addedNames,
        skippedCount,
        skippedNames,
      }),
      options: {
        parse_mode: 'Markdown',
      },
    });

    console.log(
      `✅ [sync] Sync complete: ${addedCount} added, ${skippedCount} skipped`
    );
  });
};

module.exports = voteCommand;
