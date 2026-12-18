import importlib.util
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("journey", pathlib.Path(__file__).with_name("journey-patch.py"))
journey = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journey)


class JourneyTests(unittest.TestCase):
    def test_center_changes_greeting_not_healing_prompt_or_effect(self):
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root) / "nurse.inc"
            path.write_text("EventScript_PkmnCenterNurse::\n\tmessage Text_WelcomeWantToHealPkmn\n\twaitmessage\n"
                            "\tmultichoice 19, 8, MULTICHOICE_YES_NO, FALSE\n\tspecial HealPlayerParty\n")
            journey.patch_center(path)
            text = path.read_text(encoding="utf-8")
            self.assertIn("specialvar VAR_RESULT, CoopHasNearbyPartner", text)
            self.assertIn("message Text_WelcomeWantToHealPkmn", text)
            self.assertEqual(text.count("multichoice 19, 8"), 1)
            self.assertEqual(text.count("special HealPlayerParty"), 1)
            self.assertIn('call CoopNurseGreeting\n\twaitmessage', text)

    def test_gym_adds_acknowledgment_before_original_challenge_only(self):
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root) / "gym.inc"
            path.write_text("TestLeader:: @ 1234\n\tfamechecker TEST\n\ttrainerbattle_single TEST, Intro, Defeat\n"
                            "\tsetflag BADGE\n\tend\n", encoding="utf-8")
            journey.patch_gym(path, "TestLeader", "TEST_HAS_BADGE", "TestPair",
                              [r"Vi que chegaram juntos.\p", "A batalha vale para um de cada vez.$"])
            text = path.read_text(encoding="utf-8")
            self.assertIn("TestLeader:: @ 1234\n\tcall_if_unset TEST_HAS_BADGE, TestPair\n\tfamechecker TEST", text)
            self.assertEqual(text.count("trainerbattle_single TEST, Intro, Defeat"), 1)
            self.assertEqual(text.count("setflag BADGE"), 1)
            self.assertIn("lock\n\tfaceplayer\n\tmsgbox TestPairText\n\trelease\n\treturn", text)

    def test_story_acknowledgment_does_not_change_progression(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "npc.inc"
            before = (
                "StoryNPC::\n\tlock\n\tgoto_if_set DONE, AlreadyDone\n"
                "\tcheckplayergender\n\tmsgbox Original, MSGBOX_YESNO\n"
                "\tgiveitem_msg Reward, ITEM_SS_TICKET, 1, MUS_FAN5\n"
                "\tsetflag DONE\n\trelease\n\tend\n"
            )
            path.write_text(before, encoding="utf-8")
            journey.patch_story_intro(path, "\tcheckplayergender\n", "Pair",
                                      ["Voces vieram juntos?$"])
            patched = path.read_text(encoding="utf-8")
            self.assertTrue(patched.startswith(before.replace(
                "\tcheckplayergender\n", "\tcall Pair\n\tcheckplayergender\n")))
            appended = patched[patched.index("\nPair:"):]
            self.assertIn("specialvar VAR_RESULT, CoopHasNearbyPartner", appended)
            self.assertIn("msgbox PairText", appended)
            self.assertNotIn("setflag", appended)
            self.assertNotIn("giveitem", appended)


    def test_native_minimap_hooks_are_exact_and_keep_original_callbacks(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "region_map.c"
            path.write_text('#include "global.h"\n'
                            'static void CB2_RegionMap(void);\n'
                            'static void FreeRegionMap(u8 taskId)\n{\n'
                            '    FreePlayerIcon();\n    FreeAndResetGpuRegs();\n    DestroyTask(taskId);\n}\n'
                            'static void CB2_RegionMap(void)\n{\n'
                            '    RunTasks();\n    AnimateSprites();\n}\n'
                            '        sRegionMap->type = type;\n        sRegionMap->type = type;\n', encoding='utf-8')
            journey.patch_region_map(path)
            patched = path.read_text(encoding='utf-8')
            self.assertIn('RunTasks();\n    CoopUpdateTownMap();\n    AnimateSprites();', patched)
            self.assertIn('CoopFreeTownMap();\n    FreePlayerIcon();', patched)
            self.assertIn('sRegionMap->type = type;\n        CoopBeginTownMap(type);', patched)
            self.assertIn('#include "coop-region-map.inc"', patched)


    def test_missing_or_duplicate_hooks_fail_closed(self):
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root) / "nurse.inc"
            for source in ["", "\tmessage Text_WelcomeWantToHealPkmn\n"*2]:
                path.write_text(source)
                with self.assertRaises(ValueError):
                    journey.patch_center(path)
                self.assertEqual(path.read_text(), source)


if __name__ == '__main__':
    unittest.main()
