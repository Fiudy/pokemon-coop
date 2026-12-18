#ifndef GUARD_COOP_H
#define GUARD_COOP_H

#include "global.h"

#define COOP_MAGIC 0x434F4F50
#define COOP_MAX_REMOTE_PLAYERS 8

struct CoopRemotePlayer
{
    u8 active, mapGroup, mapNum, elevation;
    s16 x, y;
    u8 facing, movementState, gender, flags;
    u32 playerHash;
};

struct CoopMailbox
{
    u32 magic, version, ackVersion, heartbeat, signature;
    struct CoopRemotePlayer players[COOP_MAX_REMOTE_PLAYERS];
    u8 startersTakenMask, storyFlagsMask, storyVersion, myStarterClaim;
    u8 starterRequest, route1IntroDone;
    u8 interactionMode, interactionSequence;
    u32 interactionTarget;
    u8 incomingMode, incomingSequence, answeredSequence, incomingAnswer;
};

void CoopUpdate(void);
void CoopSuspend(void);
bool8 CoopPlayerBlocks(s16 x, s16 y, u8 elevation);
bool8 CoopOpenInteraction(s16 x, s16 y, u8 elevation);
#endif
