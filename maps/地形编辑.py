
import tkinter as tk
from tkinter import filedialog, messagebox
from collections import deque
import json

INITIAL = [
    "11000000000000000000000000000000000111111111111111",
    "11000000000000000000000000000000010111111111111111",
    "00000000000000000000000000001111110111111111111111",
    "00000000000000000000000001111111101111111111111111",
    "00000000000000000001111111111110011111111111111111",
    "01000000000111111111111111110000111111111111100000",
    "01111111111111111110000000101111111111111111100011",
    "11111111111111000000111111111111111111111111100011",
    "11111111110000111111111111111111111111111111110011",
    "11111100001111111011111111111111111111111111111001",
    "11100011111111110011111111111111111111111111111011",
    "00011111111000000111111111111111111111111111111011",
    "11111111110000000111111111111111111111111111111111",
    "11111111110000000111111111111111111111111111111111",
    "11111111110000000111111111111111111111111111110000",
    "11111111110000000111111111111111111111111111110000",
    "11111111111000001111111111111111111111111111110000",
    "11111111111111111111111111111111111111111111110000",
    "11111111111111111111111111111111111111111111110000",
    "11111111111111111111111111111111111111111111110000",
    "11111111111111111111111111111111111111111111110000",
    "11111111111111111111111111111111110111111111110000",
    "11100011111111111111111111100000001111111111110000",
    "10000011111111111111111111101111111111011111110000",
    "00000000111000111111111111111111111110011111110000",
    "10000011111110011111111111111111111100111111110000",
    "11111111111111001111111111111111111101111111110000",
    "11111111111111100111111111111111111101111111110000",
    "11111111111111110011111111111111111001111111110000",
    "11111111111111111011111111011111111011111111110000",
    "11111111111111111011111111111111111111111111111111",
    "11111111111111111011111111111111111111111111111111",
    "11111111111111111111111111111111111111111111111111",
    "11111111111111111111111111111111111111111111111111",
    "11111111111111111011111110011111111111111111111111",
    "11111111111111111011111000111111111111111111111111",
    "11111111111111111001111111111111100000111111111111",
    "11111111111111111101111111111100001111111111111111",
    "11111111111111111101111111110001111111111111111111",
    "11111111111111111101111111100111111111111111111111",
    "11111111111111111100111111101111111111111111111111",
    "11111111111111111110111111111111111111111111111100",
    "11111111111111111110111111111111111111111000000001",
    "11111111111111111110111111111111111111100011110111",
    "11111111111111111110111111111111100000011111111111",
    "11111111111111111110111111111110001111111111111111",
    "11111111111111111110111111111111111111111111111111",
    "11111111111111111110111111000000000000000000000111",
    "11111111111111000000000000000000000000000000000011",
    "00000000000000000000000000000000000000000000000111"
]

BG = "#202832"
LAND = "#62B66D"
WATER = "#344C60"
GRID = "#263746"
BASE_CELL = 24


class TerrainEditor:
    def __init__(self, root):
        self.root = root
        self.root.title("Tugraph Terrain Editor")
        self.root.geometry("1100x760")
        self.root.minsize(700, 500)
        self.root.configure(bg=BG)

        self.width = 50
        self.height = 50
        self.grid = [list(map(int, row)) for row in INITIAL]

        self.zoom = 1.0
        self.cell_size = BASE_CELL
        self.tool = "brush"

        self.dragging = False
        self.visited = set()
        self.stroke_before = None
        self.history = []

        self.rectangles = {}

        self.build_ui()
        self.draw()

    def build_ui(self):
        header = tk.Frame(self.root, bg=BG, padx=14, pady=10)
        header.pack(fill="x")

        tk.Label(
            header,
            text="TERRAIN EDITOR",
            fg="white", bg=BG,
            font=("Arial", 18, "bold")
        ).pack(side="left")

        size_frame = tk.Frame(header, bg=BG)
        size_frame.pack(side="right")

        tk.Label(
            size_frame, text="宽", fg="white", bg=BG
        ).pack(side="left")

        self.w_entry = tk.Entry(size_frame, width=5)
        self.w_entry.insert(0, "20")
        self.w_entry.pack(side="left", padx=4)

        tk.Label(
            size_frame, text="高", fg="white", bg=BG
        ).pack(side="left")

        self.h_entry = tk.Entry(size_frame, width=5)
        self.h_entry.insert(0, "20")
        self.h_entry.pack(side="left", padx=4)

        tk.Button(
            size_frame,
            text="应用尺寸",
            command=self.resize
        ).pack(side="left", padx=5)

        body = tk.Frame(self.root, bg=BG)
        body.pack(fill="both", expand=True, padx=12, pady=5)

        # 左侧地图视口
        map_frame = tk.Frame(body, bg=BG)
        map_frame.pack(side="left", fill="both", expand=True)

        self.canvas = tk.Canvas(
            map_frame,
            bg="#101820",
            highlightthickness=0,
            cursor="crosshair"
        )

        self.hbar = tk.Scrollbar(
            map_frame,
            orient="horizontal",
            command=self.canvas.xview
        )

        self.vbar = tk.Scrollbar(
            map_frame,
            orient="vertical",
            command=self.canvas.yview
        )

        self.canvas.configure(
            xscrollcommand=self.hbar.set,
            yscrollcommand=self.vbar.set
        )

        self.canvas.grid(row=0, column=0, sticky="nsew")
        self.vbar.grid(row=0, column=1, sticky="ns")
        self.hbar.grid(row=1, column=0, sticky="ew")

        map_frame.grid_rowconfigure(0, weight=1)
        map_frame.grid_columnconfigure(0, weight=1)

        self.canvas.bind("<Button-1>", self.start_stroke)
        self.canvas.bind("<B1-Motion>", self.paint)
        self.canvas.bind("<ButtonRelease-1>", self.end_stroke)

        # Ctrl + 滚轮缩放
        self.canvas.bind("<Control-MouseWheel>", self.zoom_wheel)
        self.canvas.bind("<Control-Button-4>", self.zoom_linux)
        self.canvas.bind("<Control-Button-5>", self.zoom_linux)

        # 右侧工具栏
        side = tk.Frame(body, bg="#293542", width=205, padx=12, pady=12)
        side.pack(side="right", fill="y", padx=(12, 0))
        side.pack_propagate(False)

        tk.Label(
            side, text="绘制工具",
            fg="white", bg="#293542",
            font=("Arial", 13, "bold")
        ).pack(anchor="w", pady=(0, 10))

        for name, label in [
            ("brush", "画笔：绘制陆地"),
            ("eraser", "橡皮擦：绘制水域"),
            ("fill", "区域填充")
        ]:
            tk.Button(
                side,
                text=label,
                command=lambda n=name: self.select_tool(n),
                anchor="w",
                padx=8
            ).pack(fill="x", pady=3)

        self.tool_label = tk.Label(
            side, text="当前工具：画笔",
            fg="#B8C6D9", bg="#293542"
        )
        self.tool_label.pack(anchor="w", pady=10)

        tk.Label(
            side, text="地图信息",
            fg="white", bg="#293542",
            font=("Arial", 13, "bold")
        ).pack(anchor="w", pady=(15, 8))

        self.size_label = self.make_info(side)
        self.land_label = self.make_info(side)
        self.water_label = self.make_info(side)
        self.zoom_label = self.make_info(side)

        tk.Label(
            side, text="连通性监测",
            fg="white", bg="#293542",
            font=("Arial", 13, "bold")
        ).pack(anchor="w", pady=(22, 8))

        self.connection_label = tk.Label(
            side,
            text="正在检测...",
            fg="white",
            bg="#293542",
            justify="left",
            wraplength=175,
            font=("Arial", 11, "bold")
        )
        self.connection_label.pack(anchor="w")

        self.component_label = self.make_info(side)
        self.largest_label = self.make_info(side)

        tk.Label(
            side,
            text="连通性仅作提示，不限制编辑。",
            fg="#9CAABD",
            bg="#293542",
            wraplength=175,
            justify="left"
        ).pack(anchor="w", pady=8)

        tk.Label(
            side,
            text="缩放操作",
            fg="white", bg="#293542",
            font=("Arial", 12, "bold")
        ).pack(anchor="w", pady=(20, 5))

        tk.Label(
            side,
            text="Ctrl + 滚轮：缩放\n滚动条：移动地图",
            fg="#B8C6D9", bg="#293542",
            justify="left"
        ).pack(anchor="w")

        footer = tk.Frame(self.root, bg=BG, pady=10)
        footer.pack(fill="x")

        tk.Button(
            footer, text="撤销 Ctrl+Z",
            command=self.undo, width=14
        ).pack(side="left", padx=8)

        tk.Button(
            footer, text="重置地图",
            command=self.reset, width=12
        ).pack(side="left", padx=5)

        tk.Button(
            footer, text="导出 JSON",
            command=self.export,
            bg="#278B55", fg="white",
            width=14
        ).pack(side="right", padx=12)

        self.root.bind("<Control-z>", self.undo)

    def make_info(self, parent):
        label = tk.Label(
            parent,
            text="",
            fg="#B8C6D9",
            bg="#293542",
            justify="left",
            anchor="w"
        )
        label.pack(fill="x", pady=3)
        return label

    def select_tool(self, tool):
        self.tool = tool

        names = {
            "brush": "画笔",
            "eraser": "橡皮擦",
            "fill": "区域填充"
        }

        self.tool_label.config(
            text="当前工具：" + names[tool]
        )

    def save_history(self, state=None):
        if state is None:
            state = (
                self.width,
                self.height,
                [row[:] for row in self.grid]
            )

        self.history.append(state)

        if len(self.history) > 100:
            self.history.pop(0)

    def resize(self):
        try:
            w = int(self.w_entry.get())
            h = int(self.h_entry.get())

            if not (1 <= w <= 200 and 1 <= h <= 200):
                raise ValueError

        except ValueError:
            messagebox.showerror(
                "尺寸错误",
                "宽高必须是 1~200 的整数"
            )
            return

        self.save_history()

        new_grid = [[0] * w for _ in range(h)]

        for r in range(min(h, self.height)):
            for c in range(min(w, self.width)):
                new_grid[r][c] = self.grid[r][c]

        self.width = w
        self.height = h
        self.grid = new_grid

        self.draw()

    def draw(self):
        self.rectangles.clear()
        self.canvas.delete("all")

        s = self.cell_size

        for r in range(self.height):
            for c in range(self.width):
                x = c * s
                y = r * s

                rect = self.canvas.create_rectangle(
                    x, y, x + s, y + s,
                    fill=LAND if self.grid[r][c] else WATER,
                    outline=GRID,
                    width=1
                )

                self.rectangles[(r, c)] = rect

        self.canvas.configure(
            scrollregion=(0, 0, self.width * s, self.height * s)
        )

        self.update_info()

    def update_cell(self, r, c):
        rect = self.rectangles.get((r, c))

        if rect is not None:
            self.canvas.itemconfig(
                rect,
                fill=LAND if self.grid[r][c] else WATER
            )

    def start_stroke(self, event):
        self.dragging = True
        self.visited = set()

        self.stroke_before = (
            self.width,
            self.height,
            [row[:] for row in self.grid]
        )

        if self.tool == "fill":
            self.flood_fill(event)
            self.end_stroke()
        else:
            self.paint(event)

    def get_cell(self, event):
        s = self.cell_size
        c = int(self.canvas.canvasx(event.x) // s)
        r = int(self.canvas.canvasy(event.y) // s)

        if 0 <= r < self.height and 0 <= c < self.width:
            return r, c

        return None

    def paint(self, event):
        if not self.dragging:
            return

        cell = self.get_cell(event)

        if cell is None:
            return

        r, c = cell

        if cell in self.visited:
            return

        self.visited.add(cell)

        value = 0 if self.tool == "eraser" else 1

        if self.grid[r][c] == value:
            return

        # 不做连通性拦截
        self.grid[r][c] = value
        self.update_cell(r, c)
        self.update_info()

    def flood_fill(self, event):
        cell = self.get_cell(event)

        if cell is None:
            return

        r, c = cell
        old = self.grid[r][c]
        new = 1 - old

        q = deque([(r, c)])
        seen = {(r, c)}

        while q:
            y, x = q.popleft()

            self.grid[y][x] = new
            self.update_cell(y, x)

            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    ny, nx = y + dy, x + dx

                    if (
                        0 <= ny < self.height
                        and 0 <= nx < self.width
                        and (ny, nx) not in seen
                        and self.grid[ny][nx] == old
                    ):
                        seen.add((ny, nx))
                        q.append((ny, nx))

        self.update_info()

    def end_stroke(self, event=None):
        if not self.dragging:
            return

        self.dragging = False

        after = (
            self.width,
            self.height,
            [row[:] for row in self.grid]
        )

        if self.stroke_before is not None and self.stroke_before != after:
            self.save_history(self.stroke_before)

        self.stroke_before = None
        self.update_info()

    def zoom_wheel(self, event):
        if event.delta > 0:
            factor = 1.15
        else:
            factor = 1 / 1.15

        self.zoom_at(event, factor)
        return "break"

    def zoom_linux(self, event):
        factor = 1.15 if event.num == 4 else 1 / 1.15
        self.zoom_at(event, factor)
        return "break"

    def zoom_at(self, event, factor):
        old_size = self.cell_size
        new_size = max(6, min(60, int(old_size * factor)))

        if new_size == old_size:
            return

        # 记录鼠标指向的地图位置
        old_x = self.canvas.canvasx(event.x)
        old_y = self.canvas.canvasy(event.y)

        ratio = new_size / old_size

        self.cell_size = new_size
        self.zoom = new_size / BASE_CELL

        self.draw()

        # 缩放后保持鼠标下的地图位置
        total_w = self.width * new_size
        total_h = self.height * new_size

        target_x = old_x * ratio - event.x
        target_y = old_y * ratio - event.y

        if total_w > self.canvas.winfo_width():
            self.canvas.xview_moveto(
                max(0, min(1, target_x / total_w))
            )
        else:
            self.canvas.xview_moveto(0)

        if total_h > self.canvas.winfo_height():
            self.canvas.yview_moveto(
                max(0, min(1, target_y / total_h))
            )
        else:
            self.canvas.yview_moveto(0)

        self.zoom_label.config(
            text=f"缩放：{self.zoom * 100:.0f}%"
        )

    def get_components(self):
        visited = set()
        sizes = []

        for r in range(self.height):
            for c in range(self.width):
                if self.grid[r][c] != 1 or (r, c) in visited:
                    continue

                q = deque([(r, c)])
                visited.add((r, c))
                size = 0

                while q:
                    y, x = q.popleft()
                    size += 1

                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            ny, nx = y + dy, x + dx
                            p = (ny, nx)

                            if (
                                0 <= ny < self.height
                                and 0 <= nx < self.width
                                and self.grid[ny][nx] == 1
                                and p not in visited
                            ):
                                visited.add(p)
                                q.append(p)

                sizes.append(size)

        return sizes

    def update_info(self):
        land = sum(sum(row) for row in self.grid)
        total = self.width * self.height

        self.size_label.config(
            text=f"尺寸：{self.width} × {self.height}"
        )
        self.land_label.config(text=f"陆地：{land}")
        self.water_label.config(text=f"水域：{total - land}")
        self.zoom_label.config(
            text=f"缩放：{self.zoom * 100:.0f}%"
        )

        sizes = self.get_components()
        count = len(sizes)
        largest = max(sizes, default=0)

        self.component_label.config(
            text=f"陆地区域：{count} 个"
        )
        self.largest_label.config(
            text=f"最大区域：{largest} 格"
        )

        if count <= 1:
            self.connection_label.config(
                text="● 全部连通",
                fg="#72DB91"
            )
        else:
            self.connection_label.config(
                text="● 存在断开区域",
                fg="#FF7777"
            )

    def undo(self, event=None):
        if not self.history:
            return "break"

        self.width, self.height, self.grid = self.history.pop()

        self.w_entry.delete(0, tk.END)
        self.w_entry.insert(0, str(self.width))

        self.h_entry.delete(0, tk.END)
        self.h_entry.insert(0, str(self.height))

        self.draw()
        return "break"

    def reset(self):
        if not messagebox.askyesno("重置", "确定恢复初始地图？"):
            return

        self.save_history()

        self.width = 20
        self.height = 20
        self.grid = [list(map(int, row)) for row in INITIAL]

        self.w_entry.delete(0, tk.END)
        self.w_entry.insert(0, "20")

        self.h_entry.delete(0, tk.END)
        self.h_entry.insert(0, "20")

        self.cell_size = BASE_CELL
        self.zoom = 1.0

        self.draw()

    def export(self):
        data = {
            "format": "tugraph/1",
            "name": f"地形 {self.width}×{self.height}（带山）",
            "type": "grid",
            "width": self.width,
            "height": self.height,
            "diagonal": True,
            "terrain": [
                "".join(map(str, row))
                for row in self.grid
            ]
        }

        path = filedialog.asksaveasfilename(
            defaultextension=".json",
            filetypes=[("JSON 文件", "*.json")],
            initialfile="terrain.json"
        )

        if path:
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)

            messagebox.showinfo("导出成功", "地图已导出为 tugraph/1 JSON")


if __name__ == "__main__":
    root = tk.Tk()
    app = TerrainEditor(root)
    root.mainloop()
