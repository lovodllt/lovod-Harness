using System;
using System.Runtime.InteropServices;

public static class LookoutVoiceTyping {
    [StructLayout(LayoutKind.Sequential)]
    struct MouseInput {
        public int dx, dy;
        public uint data, flags, time;
        public UIntPtr extraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KeyboardInput {
        public ushort key, scan;
        public uint flags, time;
        public UIntPtr extraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct InputData {
        [FieldOffset(0)] public MouseInput mouse;
        [FieldOffset(0)] public KeyboardInput keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Input {
        public uint type;
        public InputData data;
    }

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint count, Input[] inputs, int size);

    static Input Key(ushort key, bool up) {
        var input = new Input();
        input.type = 1;
        input.data.keyboard.key = key;
        input.data.keyboard.flags = (key == 0x5B ? 1u : 0u) | (up ? 2u : 0u);
        return input;
    }

    public static int Main(string[] args) {
        long windowHandle;
        return args.Length == 1 && long.TryParse(args[0], out windowHandle) ? Open(windowHandle) : 1;
    }

    public static int Open(long windowHandle) {
        if (windowHandle == 0 || GetForegroundWindow() != new IntPtr(windowHandle))
            return 1;
        foreach (int key in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0x48 }) {
            if ((GetAsyncKeyState(key) & 0x8000) != 0)
                return 1;
        }
        Input[] keys = { Key(0x5B, false), Key(0x48, false), Key(0x48, true), Key(0x5B, true) };
        int size = Marshal.SizeOf(typeof(Input));
        uint sent = SendInput((uint)keys.Length, keys, size);
        if (sent == keys.Length)
            return 0;
        if (sent > 0)
            SendInput(2, new Input[] { Key(0x48, true), Key(0x5B, true) }, size);
        return 1;
    }
}
