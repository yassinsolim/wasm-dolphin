// Host-compiled checks for the save slot in core/native/dolphin_web_core.cpp.
// Built and run by tests/native-core-save-slot.test.mjs.

#include <cstdint>
#include <cstdio>

extern "C"
{
int MountDisc(const char* path);
void SetInputMask(std::uint32_t mask);
void RunFrame();
int SaveState(int slot);
int LoadState(int slot);
std::uint32_t GetFrame();
}

namespace
{
int g_failures = 0;

void expect(bool condition, const char* what)
{
  if (!condition)
  {
    std::fprintf(stderr, "FAILED: %s\n", what);
    ++g_failures;
  }
}
} // namespace

int main(int argc, char** argv)
{
  if (argc != 3)
  {
    std::fprintf(stderr, "usage: %s <disc-a> <disc-b>\n", argv[0]);
    return 2;
  }

  expect(MountDisc(argv[1]) == 1, "disc A mounts");
  RunFrame();
  RunFrame();
  expect(LoadState(0) == 0, "loading an empty slot fails");
  expect(GetFrame() == 2, "loading an empty slot leaves the running frame alone");

  expect(SaveState(0) == 1, "saving to slot 0 succeeds");
  expect(SaveState(1) == 0, "saving to an unknown slot fails");
  RunFrame();
  expect(LoadState(0) == 1, "loading the saved slot succeeds");
  expect(GetFrame() == 2, "loading restores the saved frame");

  expect(MountDisc("does-not-exist.iso") == 0, "a missing disc is rejected");
  expect(LoadState(0) == 1, "a rejected mount keeps the current disc's state");

  expect(MountDisc(argv[2]) == 1, "disc B mounts");
  RunFrame();
  expect(LoadState(0) == 0, "disc A's state does not load into disc B");
  expect(GetFrame() == 1, "the refused load leaves disc B's frame alone");

  return g_failures == 0 ? 0 : 1;
}
