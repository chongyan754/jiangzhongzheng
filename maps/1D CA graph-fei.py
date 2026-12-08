
import json
import numpy as np
import os
import sys

# =========================
# 配置
# =========================

# 第一个 C 程序生成的规则文件
INPUT_FILE = "000001211002000201102022010"

OUTPUT_FILE = "star-500-layout.json"

WIDTH = 1000
HEIGHT = 1000
ITERATIONS = 1000

# 自动机长度，必须与 C 程序运行时指定的长度一致
L = 6

np.random.seed(42)

# =========================
# 读取 C 程序生成的二进制文件
# =========================

if not os.path.exists(INPUT_FILE):
    raise FileNotFoundError(f"找不到文件: {INPUT_FILE}")

# 每个状态对应两个字节，小端序
data = np.fromfile(INPUT_FILE, dtype="<u2")

# 状态总数
n = 3 ** L

if len(data) != n:
    raise ValueError(
        f"二进制文件大小错误: "
        f"预期 {n} 个状态，实际 {len(data)} 个"
    )

if np.any(data >= n):
    raise ValueError("发现超出状态编号范围的数据，请检查二进制文件")

# =========================
# 构造图
# =========================

# 每个状态对应一个节点
nodes = [
    {
        "id": i,
        "state": np.base_repr(i, base=3).zfill(L)
    }
    for i in range(n)
]

# 每个初始状态到下一状态建立一条有向边
edges = np.column_stack((
    np.arange(n, dtype=int),
    data.astype(int)
)).tolist()

print(f"节点数量: {len(nodes)}")
print(f"边数量: {len(edges)}")

# =========================
# 初始化：椭圆云团
# =========================

center = np.array([WIDTH / 2, HEIGHT / 2])

positions = np.random.normal(
    loc=center,
    scale=[WIDTH * 0.19, HEIGHT * 0.19],
    size=(n, 2)
)

k = np.sqrt(WIDTH * HEIGHT / n)

# =========================
# 力导向布局
# =========================

# 转换为 NumPy 数组，仅用于布局计算
edge_array = np.asarray(edges, dtype=int)

for iteration in range(ITERATIONS):

    delta = (
        positions[:, None, :]
        - positions[None, :, :]
    )

    distance = np.linalg.norm(delta, axis=2)
    distance = np.maximum(distance, 0.1)

    np.fill_diagonal(distance, np.inf)

    # 节点排斥
    repulsion = (
        delta * (k * k / distance**2)[:, :, None]
    )

    force = repulsion.sum(axis=1)

    # 连边吸引
    if len(edge_array):

        src = edge_array[:, 0]
        dst = edge_array[:, 1]

        edge_delta = positions[dst] - positions[src]

        edge_distance = np.linalg.norm(
            edge_delta, axis=1
        )

        attraction = (
            edge_delta * (edge_distance / k)[:, None]
        )

        np.add.at(force, src, attraction)
        np.add.at(force, dst, -attraction)

    # 柔性椭圆约束
    normalized = (positions - center) / np.array([
        WIDTH * 0.42,
        HEIGHT * 0.42
    ])

    radius = np.linalg.norm(normalized, axis=1)

    outside = np.maximum(radius - 0.85, 0)

    boundary_force = (
        normalized
        * outside[:, None]
        * 2.0
    )

    force -= boundary_force

    # 温度衰减
    temperature = 10 * (
        1 - iteration / ITERATIONS
    ) + 0.2

    force_length = np.linalg.norm(
        force, axis=1, keepdims=True
    )

    force_length = np.maximum(force_length, 0.001)

    movement = (
        force / force_length
    ) * np.minimum(force_length, temperature)

    positions += movement

    if iteration % 50 == 0:
        print(f"布局进度: {iteration}/{ITERATIONS}")

# =========================
# 平移缩放到画布
# 不改变内部形状
# =========================

minimum = positions.min(axis=0)
maximum = positions.max(axis=0)

span = np.maximum(maximum - minimum, 1)

scale = min(
    (WIDTH - 100) / span[0],
    (HEIGHT - 100) / span[1]
)

positions = (
    positions - (minimum + maximum) / 2
) * scale + center

# =========================
# 保存 JSON
# =========================

for i, node in enumerate(nodes):
    node["x"] = round(float(positions[i, 0]), 2)
    node["y"] = round(float(positions[i, 1]), 2)

graph = {
    "format": "tugraph/1",
    "name": "star-500",
    "type": "generic",
    "width": WIDTH,
    "height": HEIGHT,
    "diagonal": False,
    "nodes": nodes,
    "edges": edges
}

# 写入文件
with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    json.dump(
        graph,
        f,
        ensure_ascii=False,
        indent=2
    )
    f.flush()
    os.fsync(f.fileno())

# =========================
# 验证 JSON
# =========================

with open(OUTPUT_FILE, "r", encoding="utf-8") as f:
    check = json.load(f)

print("\n========== 生成完成 ==========")
print("JSON 验证成功")
print("格式:", check["format"])
print("名称:", check["name"])
print("类型:", check["type"])
print("画布:", check["width"], "x", check["height"])
print("节点数量:", len(check["nodes"]))
print("边数量:", len(check["edges"]))
print("文件大小:", os.path.getsize(OUTPUT_FILE), "bytes")
print("输出文件:", OUTPUT_FILE)
print("==============================")
