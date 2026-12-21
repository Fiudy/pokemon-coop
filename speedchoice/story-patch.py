import pathlib
import re

root = pathlib.Path('.')
lab = root / 'data/maps/PalletTown_ProfessorOaksLab/scripts.inc'
text = lab.read_text(encoding='utf-8')
for starter, index in [('Bulbasaur', 1), ('Charmander', 2), ('Squirtle', 3)]:
    pattern = rf'(PalletTown_ProfessorOaksLab_EventScript_{starter}Ball::[^\n]*\n\s+lock\n\s+faceplayer\n)'
    hook = f'\tsetvar VAR_0x8004, {index}\n\tspecialvar VAR_RESULT, CoopStarterGate\n\tcompare VAR_RESULT, 0\n\tgoto_if_eq CoopStarterUnavailable\n'
    text, count = re.subn(pattern, lambda m: m[0] + hook, text)
    assert count == 1, starter
label = 'PalletTown_ProfessorOaksLab_EventScript_ChoseStarter:: @ 8169C74\n'
assert text.count(label) == 1
text = text.replace(label, label + '''\tcopyvar VAR_0x8004, PLAYER_STARTER_NUM
\taddvar VAR_0x8004, 1
\tcompare PLAYER_STARTER_NUM, 1
\tcall_if_eq CoopStarterIndexSquirtle
\tcompare PLAYER_STARTER_NUM, 2
\tcall_if_eq CoopStarterIndexCharmander
\tspecialvar VAR_RESULT, CoopRequestStarter
\tcompare VAR_RESULT, 1
\tgoto_if_eq CoopStarterAward
\tcompare VAR_RESULT, 0
\tgoto_if_eq CoopStarterUnavailable
\tsetvar VAR_0x8005, 120
CoopStarterWait:
\tdelay 1
\tspecialvar VAR_RESULT, CoopStarterGate
\tcompare VAR_RESULT, 1
\tgoto_if_eq CoopStarterAward
\tcompare VAR_RESULT, 0
\tgoto_if_eq CoopStarterUnavailable
\tsubvar VAR_0x8005, 1
\tcompare VAR_0x8005, 0
\tgoto_if_ne CoopStarterWait
\tspecial CoopCancelStarter
\ter asemonpic
\tmsgbox CoopStarterTimeoutText, MSGBOX_DEFAULT
\trelease
\tend
CoopStarterAward:
\tspecial CoopCancelStarter
'''.replace('er asemonpic', 'erasemonpic'))
# The initial check follows faceplayer, before a preview exists.
text = text.replace('\tgoto_if_eq CoopStarterUnavailable\n\tsetvar PLAYER_STARTER_NUM', '\tgoto_if_eq CoopStarterReserved\n\tsetvar PLAYER_STARTER_NUM')
text += r'''
CoopStarterIndexSquirtle:
    setvar VAR_0x8004, 3
    return
CoopStarterIndexCharmander:
    setvar VAR_0x8004, 2
    return
CoopStarterUnavailable:
    erasemonpic
CoopStarterReserved:
    special CoopCancelStarter
    msgbox CoopStarterReservedText, MSGBOX_DEFAULT
    release
    end

CoopStarterReservedText:
    .string "That partner is reserved.\p"
    .string "Please choose an open POKé BALL.$"

CoopStarterTimeoutText:
    .string "The room did not answer.\n"
    .string "Please try again.$"
'''
dex = '\tsetflag FLAG_SYS_POKEDEX_GET\n'
assert text.count(dex) == 1
text = text.replace(dex,
    '\tsetvar VAR_0x8004, 1\n\tspecialvar VAR_RESULT, CoopSharedStory\n'
    '\tcompare VAR_RESULT, 1\n\tcall_if_eq CoopSharedDexNotice\n' + dex)
text += r'''
CoopSharedDexNotice:
    msgbox CoopSharedDexText, MSGBOX_DEFAULT
    return
CoopSharedDexText:
    .string "Your group has its POKéDEX.\p"
    .string "Here is your own copy, TRAINER.$"
'''
lab.write_text(text, encoding='utf-8')

pallet = root / 'data/maps/PalletTown/scripts.inc'
text = pallet.read_text(encoding='utf-8')
encounter = '\tmsgbox PalletTown_Text_OakGrassUnsafeNeedMon\n'
assert text.count(encounter) == 1
text = text.replace(encounter, '\tcall CoopRoute1Greeting\n')
text += r'''
CoopRoute1Greeting:
    setvar VAR_0x8004, 2
    specialvar VAR_RESULT, CoopSharedStory
    compare VAR_RESULT, 1
    goto_if_eq CoopRoute1Repeat
    msgbox PalletTown_Text_OakGrassUnsafeNeedMon
    return
CoopRoute1Repeat:
    msgbox CoopRoute1RepeatText
    return
CoopRoute1RepeatText:
    .string "Your friends know the way.\p"
    .string "Come along to the LAB, TRAINER!$"
'''
pallet.write_text(text, encoding='utf-8')

specials = root / 'data/specials.inc'
text = specials.read_text(encoding='utf-8')
text = text.replace('gSpecialsEnd::', '\tdef_special CoopStarterGate\n\tdef_special CoopRequestStarter\n\tdef_special CoopCancelStarter\n\tdef_special CoopSharedStory\ngSpecialsEnd::')
specials.write_text(text, encoding='utf-8')

def replace_block(path, label, lines):
    file = root / path
    text = file.read_text(encoding='utf-8')
    pattern = rf'(^({label})::[^\n]*\n)(?:[ \t]+\.string[^\n]*\n)+'
    result, count = re.subn(pattern, lambda m: m[1] + ''.join(f'    .string "{line}"\n' for line in lines), text, flags=re.M)
    assert count == 1, label
    file.write_text(result, encoding='utf-8')

replace_block('data/maps/PalletTown/text.inc', 'PalletTown_Text_OakGrassUnsafeNeedMon',
    [r'OAK: Careful, TRAINERS!\p', r'Wild POKéMON live in tall grass.\p', r'You all need your own partners.\p', r'Come with me, everyone!$'])
replace_block('data/maps/Route1/text.inc', 'Route1_Text_CanJumpFromLedges',
    [r'TRAINERS, look at those ledges!\p', r'You can jump down from them.\p', r'Head back to PALLET TOWN\n', r'together this way.$'])
replace_block('data/text/new_game_intro.inc', 'gOakText_WelcomeToTheWorld',
    [r'Hello there, TRAINERS!\p', r'Welcome to the world\n', r'of POKéMON!\p', r'My name is OAK. They call me\n', r'the POKéMON PROFESSOR.\p$'])

menu_file = root / 'src/script_menu.c'
text = menu_file.read_text(encoding='utf-8')
table = 'const struct MultichoiceListStruct gScriptMultiChoiceMenus[] = {'
start = text.index(table) + len(table)
end = text.index('\n};', start)
entries = text[start:end].rstrip()
count = len(re.findall(r'^\s*\{', entries, flags=re.M))
assert 0 < count < 255
menu = '''
static const u8 sCoopTrade[] = _("Trocar");
static const u8 sCoopDuel[] = _("Duelo amistoso");
static const u8 sCoopPair[] = _("Formar dupla");
static const u8 sCoopCheckPair[] = _("Conferir times");
static const u8 sCoopLeavePair[] = _("Sair da dupla");
static const u8 sCoopCancel[] = _("Cancelar");
static const struct MenuAction sCoopChoices[] = {
    { sCoopTrade }, { sCoopDuel }, { sCoopPair }, { sCoopCheckPair }, { sCoopLeavePair }, { sCoopCancel }
};

'''
text = text[:start] + entries.rstrip(',') + ',\n    { sCoopChoices, NELEMS(sCoopChoices) }' + text[end:]
text = text.replace(table, menu + table)
menu_file.write_text(text, encoding='utf-8')

text = lab.read_text(encoding='utf-8')
text += f"""
CoopPlayerMenu::
    lock
    message CoopPlayerNameText
    waitmessage
    multichoice 0, 0, {count}, 0
    compare VAR_RESULT, 0
    goto_if_eq CoopRequestTrade
    compare VAR_RESULT, 1
    goto_if_eq CoopRequestDuel
    compare VAR_RESULT, 2
    goto_if_eq CoopRequestPair
    compare VAR_RESULT, 3
    goto_if_eq CoopRequestPairCheck
    compare VAR_RESULT, 4
    goto_if_ne CoopPlayerMenuDone
    msgbox CoopLeavePairText, MSGBOX_YESNO
    compare VAR_RESULT, 1
    goto_if_ne CoopPlayerMenuDone
    specialvar VAR_RESULT, CoopLeavePair
    goto CoopCheckRequest
CoopRequestPairCheck:
    specialvar VAR_RESULT, CoopCheckPair
    goto CoopCheckRequest
CoopRequestPair:
    specialvar VAR_RESULT, CoopSendPair
    goto CoopCheckRequest
CoopRequestDuel:
    specialvar VAR_RESULT, CoopSendInteraction
    goto CoopCheckRequest
CoopRequestTrade:
    specialvar VAR_RESULT, CoopSendTrade
CoopCheckRequest:
    compare VAR_RESULT, 0
    goto_if_ne CoopPlayerMenuDone
    msgbox CoopDuelAlreadyPendingText, MSGBOX_DEFAULT
CoopPlayerMenuDone:
    closemessage
    release
    end
CoopPlayerNameText:
    .string "Jogador: {{STR_VAR_1}}.$"
CoopLeavePairText:
    .string "Encerrar a dupla com este jogador?$"
CoopDuelAlreadyPendingText:
    .string "Ja existe um convite em aberto.$"
"""
lab.write_text(text, encoding='utf-8')
text = specials.read_text(encoding='utf-8')
text = text.replace('gSpecialsEnd::', '\tdef_special CoopSendInteraction\n\tdef_special CoopSendTrade\n\tdef_special CoopSendPair\n\tdef_special CoopLeavePair\n\tdef_special CoopCheckPair\ngSpecialsEnd::')
specials.write_text(text, encoding='utf-8')

field = root / 'src/field_control_avatar.c'
text = field.read_text(encoding='utf-8')
original = '''    const u8 *script = GetInteractionScript(position, metatileBehavior, direction);
    if (script == NULL)
        return FALSE;'''
replacement = '''    const u8 *script = GetInteractionScript(position, metatileBehavior, direction);
    if (script == NULL)
    {
        struct MapPosition front;
        GetInFrontOfPlayerPosition(&front);
        return CoopOpenInteraction(front.x, front.y, front.height);
    }'''
assert text.count(original) == 1
field.write_text('#include "coop.h"\n' + text.replace(original, replacement), encoding='utf-8')

avatar = root / 'src/field_player_avatar.c'
text = avatar.read_text(encoding='utf-8')
marker = '    if (collision == COLLISION_ELEVATION_MISMATCH && CanStopSurfing(x, y, direction))'
assert text.count(marker) == 1
collision = '''    if (collision == COLLISION_NONE && objectEvent->isPlayer &&
        CoopPlayerBlocks(x, y, objectEvent->currentElevation))
        return COLLISION_OBJECT_EVENT;

'''
text = text.replace(marker, collision + marker)
marker = '        IncrementGameStat(GAME_STAT_JUMPED_DOWN_LEDGES);'
assert text.count(marker) == 1
text = text.replace(marker, '''        s16 landingX = x;
        s16 landingY = y;
        MoveCoords(direction, &landingX, &landingY);
        if (objectEvent->isPlayer && CoopPlayerBlocks(landingX, landingY, objectEvent->currentElevation))
            return COLLISION_OBJECT_EVENT;
''' + marker)
avatar.write_text('#include "coop.h"\n' + text, encoding='utf-8')

text = lab.read_text(encoding='utf-8')
text += r"""
CoopIncomingMenu::
    lock
    specialvar VAR_RESULT, CoopInvitationMode
    compare VAR_RESULT, 1
    goto_if_eq CoopIncomingTrade
    compare VAR_RESULT, 2
    goto_if_eq CoopIncomingDuel
    compare VAR_RESULT, 5
    goto_if_eq CoopIncomingPair
    msgbox CoopDuoInvitationText, MSGBOX_YESNO
    goto CoopFinishInvitation
CoopIncomingTrade:
    msgbox CoopTradeInvitationText, MSGBOX_YESNO
    goto CoopFinishInvitation
CoopIncomingDuel:
    msgbox CoopDuelInvitationText, MSGBOX_YESNO
    goto CoopFinishInvitation
CoopIncomingPair:
    msgbox CoopPairInvitationText, MSGBOX_YESNO
CoopFinishInvitation:
    special CoopAnswerInvitation
    release
    end
CoopTradeInvitationText:
    .string "Convite de {STR_VAR_1}:\n"
    .string "troca. Aceitar?$"
CoopDuelInvitationText:
    .string "Convite de {STR_VAR_1}:\n"
    .string "duelo amistoso. Aceitar?$"
CoopDuoInvitationText:
    .string "Accept an NPC duo invitation?$"
CoopPairInvitationText:
    .string "{STR_VAR_1} quer formar dupla.\n"
    .string "Aceitar?$"

CoopDuelFeedbackMenu::
    lock
    specialvar VAR_RESULT, CoopDuelFeedbackKind
    compare VAR_RESULT, 1
    goto_if_eq CoopDuelFeedbackSent
    compare VAR_RESULT, 2
    goto_if_eq CoopDuelFeedbackDeclined
    compare VAR_RESULT, 3
    goto_if_eq CoopDuelFeedbackExpired
    compare VAR_RESULT, 5
    goto_if_eq CoopDuelFeedbackCancelled
    compare VAR_RESULT, 7
    goto_if_eq CoopPairFeedbackAccepted
    compare VAR_RESULT, 8
    goto_if_eq CoopPairFeedbackEnded
    compare VAR_RESULT, 9
    goto_if_eq CoopPairCheckWaiting
    compare VAR_RESULT, 10
    goto_if_eq CoopPairCheckReady
    compare VAR_RESULT, 11
    goto_if_eq CoopPairCheckSave
    compare VAR_RESULT, 12
    goto_if_eq CoopPairCheckTeam
    compare VAR_RESULT, 13
    goto_if_eq CoopPairCheckPartner
    compare VAR_RESULT, 14
    goto_if_eq CoopPairCheckRetry
    msgbox CoopFeedbackUnavailableText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopDuelFeedbackSent:
    msgbox CoopFeedbackSentText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopDuelFeedbackDeclined:
    msgbox CoopFeedbackDeclinedText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopDuelFeedbackExpired:
    msgbox CoopFeedbackExpiredText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopDuelFeedbackCancelled:
    msgbox CoopFeedbackCancelledText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairFeedbackAccepted:
    msgbox CoopPairAcceptedText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairFeedbackEnded:
    msgbox CoopPairEndedText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckWaiting:
    msgbox CoopPairCheckWaitingText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckReady:
    msgbox CoopPairCheckReadyText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckSave:
    msgbox CoopPairCheckSaveText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckTeam:
    msgbox CoopPairCheckTeamText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckPartner:
    msgbox CoopPairCheckPartnerText, MSGBOX_DEFAULT
    goto CoopDuelFeedbackDone
CoopPairCheckRetry:
    msgbox CoopPairCheckRetryText, MSGBOX_DEFAULT
CoopDuelFeedbackDone:
    release
    end
CoopFeedbackSentText:
    .string "Convite enviado.$"
CoopFeedbackDeclinedText:
    .string "O outro jogador recusou o convite.$"
CoopFeedbackExpiredText:
    .string "O convite expirou.$"
CoopFeedbackUnavailableText:
    .string "Esta opcao esta indisponivel agora.$"
CoopFeedbackCancelledText:
    .string "Convite cancelado.$"
CoopPairAcceptedText:
    .string "Dupla formada!$"
CoopPairEndedText:
    .string "Dupla encerrada.$"
CoopPairCheckWaitingText:
    .string "Aguardando a conferencia do parceiro.$"
CoopPairCheckReadyText:
    .string "Os dois times estao aptos.$"
CoopPairCheckSaveText:
    .string "Salve pelo menu START e aguarde\n"
    .string "a sincronizacao. Tente de novo.$"
CoopPairCheckTeamText:
    .string "Seu time salvo precisa de um\n"
    .string "POKéMON apto para lutar.$"
CoopPairCheckPartnerText:
    .string "Seu parceiro precisa conferir\n"
    .string "o time dele de novo.$"
CoopPairCheckRetryText:
    .string "Conferencia indisponivel.\n"
    .string "Tentem de novo.$"
"""
lab.write_text(text, encoding='utf-8')
text = specials.read_text(encoding='utf-8')
text = text.replace('gSpecialsEnd::', '\tdef_special CoopInvitationMode\n\tdef_special CoopAnswerInvitation\n\tdef_special CoopDuelFeedbackKind\ngSpecialsEnd::')
specials.write_text(text, encoding='utf-8')

# Janice is the first route-trainer pilot. Only manual interaction opens the
# selector; the engine's automatic line-of-sight challenge stays intact.
text = menu_file.read_text(encoding='utf-8')
m = '    { sCoopChoices, NELEMS(sCoopChoices) }'
assert text.count(m) == 1
text = text.replace(m, m + ',\n    { sCoopTrainerChoices, NELEMS(sCoopTrainerChoices) }')
text = text.replace(table, '''static const u8 sCoopSolo[] = _("Solo 1-on-1");
static const u8 sCoopPartner[] = _("Invite for 2-on-2");
static const struct MenuAction sCoopTrainerChoices[] = {
    { sCoopSolo }, { sCoopPartner }, { sCoopCancel }
};

''' + table)
menu_file.write_text(text, encoding='utf-8')

text = field.read_text(encoding='utf-8')
marker = '    ScriptContext1_SetupScript(script);\n    return TRUE;'
# Only the manual interaction path has this sound guard immediately above it.
prefix = '        PlaySE(SE_SELECT);\n\n'
assert text.count(prefix + marker) == 1
text = text.replace(prefix + marker, prefix + '''    {
        extern const u8 Route3_EventScript_Janice[];
        extern const u8 CoopJaniceMenu[];
        if (script == Route3_EventScript_Janice)
            script = CoopJaniceMenu;
    }
''' + marker)
field.write_text(text, encoding='utf-8')

text = lab.read_text(encoding='utf-8')
text += f"""
CoopJaniceMenu::
    lock
    multichoice 0, 0, {count + 1}, 0
    compare VAR_RESULT, 0
    goto_if_eq CoopJaniceSolo
    compare VAR_RESULT, 1
    goto_if_ne CoopJaniceCancel
    specialvar VAR_RESULT, CoopInviteTrainerPartner
    compare VAR_RESULT, 0
    goto_if_ne CoopJaniceCancel
    msgbox CoopNoPartnerText, MSGBOX_DEFAULT
CoopJaniceCancel:
    release
    end
CoopJaniceSolo:
    release
    goto Route3_EventScript_Janice
CoopNoPartnerText:
    .string "No partner nearby is ready.$"
"""
lab.write_text(text, encoding='utf-8')
text = specials.read_text(encoding='utf-8')
assert text.count('gSpecialsEnd::') == 1
specials.write_text(text.replace('gSpecialsEnd::', '\tdef_special CoopInviteTrainerPartner\ngSpecialsEnd::'), encoding='utf-8')
