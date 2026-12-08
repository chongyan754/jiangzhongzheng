
import json
import random

# 配置
NODE_COUNT = 500
EDGES_PER_NODE = 1
WIDTH = 51
HEIGHT = 51
OUTPUT_FILE = "star-500.json"

# 创建节点
nodes = [
    {"id": i, "x": 0, "y": 0}
    for i in range(NODE_COUNT)
]

# 生成无向边
edges = set()

for i in range(NODE_COUNT):
    # 随机选择两个不同的节点
    targets = random.sample(
        [j for j in range(NODE_COUNT) if j != i],
        EDGES_PER_NODE
    )

    for target in targets:
        # 转换为无向边
        edge = (min(i, target), max(i, target))
        edges.add(edge)

# 组装 JSON
graph = {
    "format": "tugraph/1",
    "name": "star-500",
    "type": "generic",
    "width": WIDTH,
    "height": HEIGHT,
    "diagonal": False,
    "nodes": nodes,
    "edges": [list(edge) for edge in sorted(edges)]
}

# 输出 JSON 文件
with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    json.dump(graph, f, ensure_ascii=False, indent=2)

print(f"生成完成: {OUTPUT_FILE}")
print(f"节点数量: {len(nodes)}")
print(f"无向边数量: {len(edges)}")
