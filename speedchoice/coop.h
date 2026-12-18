#ifndef GUARD_COOP_H
#define GUARD_COOP_H

#include "global.h"

#define COOP_MAGIC 0x434F4F50
#define COOP_MAX_REMOTE_PLAYERS 8
#define COOP_UX_MAGIC 0x31585550
#define COOP_UX_NAME_BYTES 13
#define COOP_MAP_MAGIC 0x3150414D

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
    // Versioned UI tail; offsets 0–163 remain compatible with the old bridge.
    u32 uxMagic;
    u8 peerNames[COOP_MAX_REMOTE_PLAYERS][COOP_UX_NAME_BYTES];
    u8 incomingName[COOP_UX_NAME_BYTES];
    u8 feedbackSequence, feedbackKind, uxReserved;
    u32 mapMagic;
    u8 peerSections[COOP_MAX_REMOTE_PLAYERS];
    u8 localPeerDistance, mapReserved[3];
    u8 peerGenders[COOP_MAX_REMOTE_PLAYERS];
    u8 nearPeerGender, farPeerGender, genderReserved[2];
};

extern volatile struct CoopMailbox gCoopMailbox;
void CoopInitMapMailbox(void);
void CoopUpdate(void);
void CoopSuspend(void);
bool8 CoopPlayerBlocks(s16 x, s16 y, u8 elevation);
bool8 CoopOpenInteraction(s16 x, s16 y, u8 elevation);
#endif
