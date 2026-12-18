"""Apply proximity-aware NPC text while leaving the original scripts intact."""

import pathlib
import re
import sys
import unicodedata


def replace_once(text, needle, replacement):
    if text.count(needle) != 1:
        raise ValueError(f"Expected one journey hook: {needle!r}")
    return text.replace(needle, replacement, 1)


def text_block(label, lines):
    if not lines or not lines[-1].endswith('$') or any('"' in x for x in lines):
        raise ValueError(f"Invalid native text: {label}")
    # The upstream FireRed charmap has no glyph for some Portuguese accents (e.g. ã).
    rom_lines = [''.join(c for c in unicodedata.normalize('NFKD', line) if not unicodedata.combining(c))
                 for line in lines]
    return f"\n{label}:\n" + ''.join(f'\t.string "{line}"\n' for line in rom_lines)


def patch_center(path):
    source = path.read_text(encoding='utf-8')
    source = replace_once(source, '\tmessage Text_WelcomeWantToHealPkmn\n', '\tcall CoopNurseGreeting\n')
    source += """
CoopNurseGreeting:
	specialvar VAR_RESULT, CoopHasNearbyPartner
	compare VAR_RESULT, TRUE
	goto_if_eq CoopNurseTogether
	message Text_WelcomeWantToHealPkmn
	return
CoopNurseTogether:
	message CoopNurseTogetherText
	return
"""
    source += text_block("CoopNurseTogetherText", [
        r"Vocês viajaram juntos?\p",
        r"Cuido de uma equipe por vez.\n",
        "Quer que eu cuide da sua?$",
    ])
    path.write_text(source, encoding='utf-8')


def patch_gym(path, label, defeated_flag, coop_label, lines):
    source = path.read_text(encoding='utf-8')
    source, count = re.subn(rf'^(?P<label>{re.escape(label)}::[^\n]*\n)', lambda m:
                           m.group('label') + f'\tcall_if_unset {defeated_flag}, {coop_label}\n', source, flags=re.M)
    if count != 1:
        raise ValueError(f"Expected one gym hook: {label}")
    source += f"""
{coop_label}:
	specialvar VAR_RESULT, CoopHasNearbyPartner
	compare VAR_RESULT, TRUE
	goto_if_eq {coop_label}Talk
	return
{coop_label}Talk:
	lock
	faceplayer
	msgbox {coop_label}Text
	release
	return
"""
    source += text_block(coop_label + 'Text', lines)
    path.write_text(source, encoding='utf-8')


def patch_existing_npc(path, original, coop_label, lines, message_mode=''):
    source = path.read_text(encoding='utf-8')
    source = replace_once(source, f'\tmsgbox {original}{message_mode}\n', f'\tcall {coop_label}\n')
    source += f"""
{coop_label}:
	specialvar VAR_RESULT, CoopHasNearbyPartner
	compare VAR_RESULT, TRUE
	goto_if_eq {coop_label}Talk
	msgbox {original}{message_mode}
	return
{coop_label}Talk:
	msgbox {coop_label}Text{message_mode}
	return
"""
    source += text_block(coop_label + 'Text', lines)
    path.write_text(source, encoding='utf-8')


def patch_story_intro(path, anchor, coop_label, lines):
    source = path.read_text(encoding='utf-8')
    source = replace_once(source, anchor, f'\tcall {coop_label}\n' + anchor)
    source += f"""
{coop_label}:
	specialvar VAR_RESULT, CoopHasNearbyPartner
	compare VAR_RESULT, TRUE
	goto_if_eq {coop_label}Talk
	return
{coop_label}Talk:
	msgbox {coop_label}Text
	return
"""
    source += text_block(coop_label + 'Text', lines)
    path.write_text(source, encoding='utf-8')


def patch_region_map(path, include_source=None):
    source = path.read_text(encoding='utf-8')
    source = replace_once(source, '#include "global.h"\n',
                          '#include "global.h"\n#include "coop.h"\n')
    decl = 'static void CB2_RegionMap(void);\n'
    source = replace_once(source, decl, decl + 'static void CoopBeginTownMap(u8 type);\n'
                          'static void CoopUpdateTownMap(void);\nstatic void CoopFreeTownMap(void);\n')
    begin = '        sRegionMap->type = type;\n'
    if source.count(begin) != 2:
        raise ValueError("Expected two native Region Map constructors")
    source = source.replace(begin, begin + '        CoopBeginTownMap(type);\n')
    cleanup = '    FreePlayerIcon();\n    FreeAndResetGpuRegs();\n    DestroyTask(taskId);\n'
    source = replace_once(source, cleanup, '    CoopFreeTownMap();\n' + cleanup)
    prefix = 'static void CB2_RegionMap(void)\n{\n    RunTasks();\n'
    source = replace_once(source, prefix, prefix + '    CoopUpdateTownMap();\n')
    source += '\n#include "coop-region-map.inc"\n'
    path.write_text(source, encoding='utf-8')
    if include_source is not None:
        path.with_name('coop-region-map.inc').write_bytes(include_source.read_bytes())


def apply(root):
    patch_region_map(root / 'src/region_map.c', pathlib.Path(__file__).with_name('coop-region-map.inc'))
    patch_center(root / 'data/scripts/pkmn_center_nurse.inc')
    specials = root / 'data/specials.inc'
    code = specials.read_text(encoding='utf-8')
    specials.write_text(replace_once(code, 'gSpecialsEnd::', '\tdef_special CoopHasNearbyPartner\ngSpecialsEnd::'),
                        encoding='utf-8')
    for city, leader, flag, lines in [
        ('PewterCity', 'Brock', 'BROCK', [
            r"Chegaram juntos a Pewter?\p", r"Seu parceiro pode torcer,\n", "mas o desafio é seu.$"]),
        ('CeruleanCity', 'Misty', 'MISTY', [
            r"Vejo que veio com companhia.\p", r"Cada treinador ganha a sua\n", "insígnia aqui.$"]),
        ('VermilionCity', 'LtSurge', 'LT_SURGE', [
            r"Uma dupla, hein?\p", r"Quero ver como cada um encara\n", "a pressão da minha equipe!$"]),
        ('CeladonCity', 'Erika', 'ERIKA', [
            r"Que bom ter companhia na rota.\p", r"Aqui, cada treinador floresce\n", "no seu próprio ritmo.$"]),
    ]:
        patch_gym(root / f'data/maps/{city}_Gym/scripts.inc', f'{city}_Gym_EventScript_{leader}',
                  f'FLAG_DEFEATED_{flag}', f'CoopJourney{leader}', lines)
    patch_existing_npc(root / 'data/maps/ViridianForest/scripts.inc',
                       'ViridianForest_Text_RanOutOfPokeBalls', 'CoopJourneyForestBoy',
                       [r"Vocês vão explorar juntos?\p", r"Enfraqueçam o Pokémon antes\n",
                        r"de jogar a Poké Bola.\p", "Cada um faz a sua captura!$"], ', MSGBOX_NPC')
    patch_existing_npc(root / 'data/maps/PalletTown_ProfessorOaksLab/scripts.inc',
                       'PalletTown_ProfessorOaksLab_Text_OakThreeMonsChooseOne', 'CoopJourneyOak',
                       [r"OAK: Vejo que vieram juntos!\p", r"Cada treinador escolhe o seu\n",
                        "primeiro parceiro.$"])


    patch_story_intro(
        root / 'data/maps/Route25_SeaCottage/scripts.inc',
        '\tcheckplayergender\n\tcompare VAR_RESULT, MALE\n'
        '\tgoto_if_eq Route25_SeaCottage_EventScript_BillAskForHelpMale\n',
        'CoopJourneyBill',
        [r"Vieram juntos ate aqui?\p", r"Preciso de ajuda na cabine.\n",
         "A maquina e de um por vez.$"],
    )
    patch_story_intro(
        root / 'data/maps/SSAnne_CaptainsOffice/scripts.inc',
        '\tmsgbox SSAnne_CaptainsOffice_Text_CaptainIFeelSeasick\n',
        'CoopJourneyCaptain',
        [r"Uma dupla a bordo?\p", r"Ajudem um ao outro na viagem.\n",
         "Meu segredo eu ensino a cada um.$"],
    )


if __name__ == '__main__':
    apply(pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path('.'))
